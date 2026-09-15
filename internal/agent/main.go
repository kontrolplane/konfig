package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/kontrolplane/konfig/internal/version"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/nats-io/nats.go"

	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	defaultNatsURL = "nats://localhost:4222"

	// The beat, and the spread that keeps agents which started or reconnected
	// together off the same tick - a thundering herd of writes on the
	// controlplane and its database. Each interval is the base plus a random
	// fraction of the jitter, and a one-time startup offset desyncs the initial
	// phase. Jitter, not a controlplane-assigned schedule; add central pacing
	// only if a measured fleet still spikes.
	//
	// Both come from pkg/types, with the controlplane's offline window derived
	// from them, so raising the beat cannot silently take the fleet offline.
	heartbeatInterval = types.HeartbeatInterval
	heartbeatJitter   = types.HeartbeatJitter
	// factsResendInterval is how often a heartbeat carries the whole fact map
	// even though nothing changed, so a controlplane whose stored facts have
	// drifted from the host's - a restore, a hand-deleted row - is corrected
	// within one window rather than waiting for a fact to change. Two minutes
	// against a ten-second beat means one beat in twelve carries facts.
	factsResendInterval = 2 * time.Minute
)

// factsSenderVersion tells the controlplane this agent understands the
// fingerprint protocol, so a heartbeat arriving without facts means "unchanged"
// rather than "this agent has none".
//
// An older agent sends neither this nor facts_hash, and its heartbeats always
// carry the full map - so the controlplane can tell the two apart and keep
// handling old agents exactly as before. That matters during a rolling upgrade,
// where both are in the fleet at once, and it is why the absence of facts is
// never read as an instruction on its own.
const factsSenderVersion = 1

type Agent struct {
	id         string
	name       string
	token      func() string
	messageBus *messagebus.MessageBus

	// What the controlplane is believed to hold, and when it was last sent in
	// full. Guarded because the heartbeat loop is not the only writer: a
	// facts_request arrives on the subscription goroutine and answers from
	// there. Both zero at start, so the first beat of a fresh process always
	// carries facts: registration must not wait for a resend window.
	factsMutex      sync.Mutex
	sentFingerprint string
	sentAt          time.Time

	// stop is closed on SIGTERM, ending the heartbeat loop.
	stop chan struct{}

	// tasks carries dispatched work to a worker of its own.
	//
	// executeTask used to run on the subscription goroutine, where a converge
	// legitimately holds it for the fifteen-minute command deadline. Everything
	// else the controlplane sends queues behind that - including facts_request,
	// which it sends precisely when it cannot place this host at all, so the
	// host stays missing from the fleet until an apt-get finishes. Depth one
	// because a second converge queued behind the first is the most that is ever
	// useful; the controlplane's own timeout sweep handles the rest.
	tasks chan *types.Message
	// running closes when the task worker has finished, so a drain can wait for
	// work in flight.
	running      chan struct{}
	shutdownOnce sync.Once
}

// NewAgent creates an agent that communicates over the given message bus. The
// token, when non-empty, is sent with register and heartbeat messages so the
// controlplane can reject agents that do not share the secret.
func NewAgent(id, name string, token func() string, messageBus *messagebus.MessageBus) *Agent {
	return &Agent{
		id:         id,
		name:       name,
		token:      token,
		messageBus: messageBus,
		stop:       make(chan struct{}),
		tasks:      make(chan *types.Message, 1),
		running:    make(chan struct{}),
	}
}

// Start subscribes to controlplane messages, registers the agent, and blocks
// until the process is asked to stop.
//
// It used to block on `select {}`, which is a wait nothing can end - so the
// deferred Close on the message bus was unreachable and SIGTERM reached a
// process with no handler, which Go answers by terminating immediately. That is
// the common case rather than an edge one: the documented way to upgrade an
// agent is a converge that installs a new package and restarts the unit, so
// every rollout killed a converge mid-apt-get and dropped the task result
// sitting in the write buffer. Across a thousand hosts that is a thousand
// spurious timeouts and a thousand interrupted package operations.
func (a *Agent) Start() error {

	slog.Info("starting agent", slog.String("agent_id", a.id))

	err := a.messageBus.SubscribeAgent(a.id, a.handleMessage)
	if err != nil {
		return err
	}

	a.register()

	panics.Go("heartbeat", a.heartbeat)
	panics.Go("task worker", a.workTasks)

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(signals)

	received := <-signals
	slog.Info("agent stopping", slog.String("signal", received.String()), slog.String("agent_id", a.id))

	return a.Shutdown()
}

// shutdownGrace bounds how long a stop waits for work in flight.
//
// Under systemd's default TimeoutStopSec of 90 seconds, so a converge that is
// most of the way through a package install gets the chance to finish rather
// than being SIGKILLed - while still stopping long before the supervisor loses
// patience and does it anyway.
const shutdownGrace = 30 * time.Second

// Shutdown ends the loops, waits for a task already running, and drains the bus.
//
// Guarded by a Once because it is exported and the signal path is not the only
// caller a future one could have: closing a closed channel is a panic, and this
// runs at exactly the moment a panic is least likely to be noticed.
func (a *Agent) Shutdown() error {

	var err error
	a.shutdownOnce.Do(func() { err = a.shutdown() })
	return err
}

func (a *Agent) shutdown() error {

	// Order, and each step is here because the next one would otherwise break it.
	//
	// 1. Stop the heartbeat loop.
	close(a.stop)

	// 2. Stop inbound delivery before closing the task queue. handleMessage runs
	//    on the subscription goroutine and is the only producer, and a select
	//    with a send case on a closed channel does not skip that case - it is
	//    ready, and chosen at random against the others. Closing first meant
	//    roughly a coin flip, per task arriving in the shutdown window, between
	//    being queued and panicking. A drift converge dispatched during a
	//    thirty-second stop is entirely ordinary.
	if a.messageBus != nil {
		a.messageBus.DrainSubscriptions(shutdownGrace)
	}

	// 3. Now nothing can be produced, so closing ends the worker after it has
	//    finished what it already has.
	close(a.tasks)

	select {
	case <-a.running:
	case <-time.After(shutdownGrace):
		slog.Warn("a task was still running at the shutdown deadline; its result will not be sent",
			slog.String("agent_id", a.id))
	}

	// 4. Drained rather than closed, so the result the task just published leaves
	//    the write buffer before the connection goes.
	return a.messageBus.Drain()
}

// workTasks runs dispatched tasks one at a time, off the subscription goroutine.
func (a *Agent) workTasks() {
	defer close(a.running)

	for message := range a.tasks {
		func() {
			defer panics.Guard("task " + message.TaskId)
			a.executeTask(message)
		}()
	}
}

func (a *Agent) register() {

	message := &types.Message{
		Type:    types.MessageTypeRegister,
		AgentId: a.id,
		Payload: types.MustPayload(map[string]interface{}{
			"name":  a.name,
			"token": a.token(),
			"facts": collectFacts(),
		}),
		Timestamp: time.Now(),
	}

	a.publish("register", message)
}

// publish sends a message to the controlplane and reports what happened.
//
// Every one of these used to discard the error, which beacon.go did not and the
// controlplane's own dispatch does not - so it was an inconsistency rather than
// a house style. It matters because nothing bounded the payload: a shell task
// echoing a log file, or a package inventory from a host with four thousand
// entries, exceeds the bus's max_payload and the publish fails. Discarded, that
// is a result which never arrives, is swept as timed out two minutes later, and
// reports a host as unreachable because of how much it had to say.
//
// Over the limit, a truncated message goes instead - the failure is worth more
// than the output. Anything else is logged: there is no retry here on purpose,
// because a task the controlplane never hears about is exactly what its timeout
// sweep exists to catch, and a retry loop against a broker that is down is how
// an agent stops doing anything else.
func (a *Agent) publish(kind string, message *types.Message) {

	err := a.messageBus.PublishToControlplane(message)
	if err == nil {
		return
	}

	if errors.Is(err, nats.ErrMaxPayload) {
		slog.Error("message too large for the bus, sending a truncated one",
			slog.String("kind", kind), slog.String("task_id", message.TaskId), slog.Any("error", err))

		truncated := &types.Message{
			Type:      message.Type,
			AgentId:   message.AgentId,
			TaskId:    message.TaskId,
			Timestamp: message.Timestamp,
			Payload: types.MustPayload(map[string]interface{}{
				// Naming the change, not just the limit. This replaces the
				// whole report - every resource's verdict and every failure
				// reason - so without it an operator learns that something was
				// too big and nothing about what the host actually did.
				"error": "the agent's report was too large for the message bus, so the detail could not be sent " +
					"(the changes themselves were applied): " + err.Error(),
			}),
		}
		if retryErr := a.messageBus.PublishToControlplane(truncated); retryErr != nil {
			slog.Error("the truncated message could not be sent either",
				slog.String("kind", kind), slog.Any("error", retryErr))
		}
		return
	}

	slog.Error("publishing to the controlplane failed",
		slog.String("kind", kind), slog.String("task_id", message.TaskId), slog.Any("error", err))
}

// heartbeat reports this agent to the controlplane on a fixed interval, after a
// one-time random phase offset in [0, interval) so agents that booted together
// - a fleet deploy, or all of them reconnecting after a controlplane restart -
// do not all land on the same tick.
func (a *Agent) heartbeat() {

	select {
	case <-time.After(time.Duration(rand.Int63n(int64(heartbeatInterval)))):
	case <-a.stop:
		return
	}

	for {
		a.sendHeartbeat(false)

		select {
		case <-time.After(heartbeatDelay()):
		case <-a.stop:
			return
		}
	}
}

// sendHeartbeat publishes one beat. force carries the whole fact map regardless
// of what the controlplane is believed to hold, which is what answers a
// facts_request.
func (a *Agent) sendHeartbeat(force bool) {

	a.publish("heartbeat", &types.Message{
		Type:      types.MessageTypeHeartbeat,
		AgentId:   a.id,
		Payload:   types.MustPayload(a.heartbeatPayload(force)),
		Timestamp: time.Now(),
	})
}

// heartbeatPayload builds one beat's payload and records what it sent, so the
// decision of when facts travel is one function with no bus in it.
func (a *Agent) heartbeatPayload(force bool) map[string]interface{} {

	facts := collectFacts()
	fingerprint := types.FactsFingerprint(facts)

	payload := map[string]interface{}{
		"name":         a.name,
		"token":        a.token(),
		"facts_hash":   fingerprint,
		"facts_sender": factsSenderVersion,
	}

	// Facts travel when they changed, when the controlplane asks, and
	// periodically regardless.
	//
	// The periodic resend is what makes this safe rather than merely small.
	// The agent's idea of what the controlplane holds is a guess: a
	// controlplane restored from an older backup, a row deleted by hand, or
	// a deregistered agent that is still running all leave the two
	// disagreeing, and a protocol that only ever sent deltas would stay
	// wrong until the agent happened to change a fact. Resending in full
	// every factsResendInterval bounds that disagreement to one window
	// instead of forever, and still drops the steady-state fact write by
	// ~92%.
	//
	// A guess is also all it is, which is why force exists. A beat is
	// published, never acknowledged, so "I sent my facts once" does not mean
	// they landed: the controlplane may have rejected the beat because no
	// organisation held the token yet, which is the ordinary state of a stack
	// whose operator has not signed in. Bounding that on the resend window
	// alone made the agents of `make stack.up.github` invisible for up to two
	// minutes after the sign-in that claims their token. The controlplane asks
	// instead, and the answer is one round trip rather than one window.
	a.factsMutex.Lock()
	if force || fingerprint != a.sentFingerprint || time.Since(a.sentAt) >= factsResendInterval {
		payload["facts"] = facts
		a.sentFingerprint = fingerprint
		a.sentAt = time.Now()
	}
	a.factsMutex.Unlock()

	return payload
}

// heartbeatDelay is the wait before the next heartbeat: the base interval plus a
// random jitter in [0, heartbeatJitter), so the fleet stays spread out over time
// rather than realigning after a shared event.
func heartbeatDelay() time.Duration {
	return heartbeatInterval + time.Duration(rand.Int63n(int64(heartbeatJitter)))
}

// rejectTask tells the controlplane now that this task will not run.
//
// A task the agent never accepted has no report and no result, only a reason -
// which is exactly the shape handleTaskResult already treats as a failure, so
// this needs no new message type and no controlplane change.
func (a *Agent) rejectTask(message *types.Message, reason string) {

	a.publish("task rejected", &types.Message{
		Type:      types.MessageTypeTaskResult,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Payload:   types.MustPayload(map[string]interface{}{"error": reason}),
		Timestamp: time.Now(),
	})
}

func (a *Agent) handleMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeTask:
		// Queued rather than run here, so a converge cannot block the
		// facts_request below behind its fifteen-minute deadline.
		select {
		case a.tasks <- message:
		case <-a.stop:
			// Shutting down. Say so rather than dropping it: the agent restart
			// that a converge triggers is the documented upgrade path, so this
			// fires across a whole fleet on every rollout, and the alternative
			// is a false "host unreachable" five minutes later on every host.
			a.rejectTask(message, "agent is shutting down")
		default:
			// One running and one queued is the limit, and a third is refused
			// now rather than left for the controlplane to time out.
			//
			// Dropping it in silence meant the operator waited the full
			// taskTimeout - five minutes - and was then told "task timed out: no
			// result from agent", which is false: the agent refused in
			// milliseconds and knew why. The wave that dispatched it had already
			// given up at two minutes, and the metrics counted it as an
			// unreachable host.
			//
			// No new message type is needed. A result carrying an error is
			// failed immediately by handleTaskResult, so this lands as a real
			// failure with a real reason, in milliseconds.
			slog.Warn("refusing a task: one is already running and another is queued",
				slog.String("task_id", message.TaskId), slog.String("agent_id", a.id))
			a.rejectTask(message, "agent is busy: one task is running and another is already queued")
		}
	case types.MessageTypeFactsRequest:
		// Answered now rather than on the next tick: the controlplane only asks
		// when it cannot place this host at all, so the host is missing from the
		// fleet until this beat arrives.
		slog.Debug("controlplane asked for facts", slog.String("agent_id", a.id))
		a.sendHeartbeat(true)
	}
}

// executeTask runs one dispatched task and reports the outcome.
//
// The ack is sent before the work starts, so the controlplane can tell a task
// that began and may legitimately run long from one that was never picked up.
// The report and the failure then travel together: a converge where nine
// resources changed and one failed used to send only the error, so the whole
// report ended up in the task's error field with result empty, leaving the
// console a failure with no detail and the detail with no home. Both are sent
// now, with the structured report alongside them.
// resultPayload builds what a finished task sends back.
//
// A converge sends its report and not a second copy of the report's prose.
// executeTaskType returns report.Text as the flat result *and* the whole
// StateReport, which contains Text again - and every resource's Diff a third
// time, since renderReport inlines them. Every row in the tasks table therefore
// stored `result` and `report->>'text'` byte-identical: measured against a live
// fleet, 172 rows out of 172, 107 kB duplicated against 229 kB of report.
//
// It matters beyond the bytes. The NATS payload ceiling is 1 MB, and when a
// report crosses it publish() replaces the entire message with a bare error
// string - so the doubling brought that cliff forward to half the resource count
// it should have been, and the converge that actually changed the host is the one
// whose detail is discarded.
//
// Readers already coalesce `report->>'text'` over `result`, so dropping it needs
// no change on the other side. Only for a converge, though: a `query` task also
// returns both, but there the two are different things - prose in one, rows in
// the other - and its report carries no `text` to fall back to.
func resultPayload(result string, structured any, err error) map[string]interface{} {

	payload := map[string]interface{}{}

	_, isConverge := structured.(*types.StateReport)
	if result != "" && !isConverge {
		payload["result"] = result
	}
	if err != nil {
		payload["error"] = err.Error()
	}
	if structured != nil {
		payload["report"] = structured
	}
	return payload
}

// logTaskOutcome writes the one line that says what a task actually did.
//
// The agent used to log only that a task had started, so a fleet's whole record
// of itself was a stream of task ids: no duration, no counts, no success or
// failure. A converge that failed outright logged nothing at all locally, since
// the error travels in the result payload. The numbers were already in hand -
// applyState returns a StateReport carrying all four verdict counts - and were
// marshalled onto the bus and then dropped on the floor.
//
// One line per task, at the end, so the volume is unchanged (a drift check is
// one converge) while the content is not. A converge with failures is a warning:
// the count is the thing an operator greps for, and "changed=0 failed=0" is the
// steady state that should look boring.
func logTaskOutcome(taskId, agentId string, took time.Duration, structured any, err error) {

	attrs := []any{
		slog.String("task_id", taskId),
		slog.String("agent_id", agentId),
		slog.Int64("duration_ms", took.Milliseconds()),
	}

	report, isState := structured.(*types.StateReport)
	if isState && report != nil {
		attrs = append(attrs,
			slog.Int("changed", report.Changed),
			slog.Int("failed", report.Failed),
			slog.Int("skipped", report.Skipped),
			slog.Int("unchanged", report.Unchanged),
		)
	}

	switch {
	case err != nil:
		slog.Error("task failed", append(attrs, slog.Any("error", err))...)
	case isState && report != nil && report.Failed > 0:
		slog.Warn("converge finished with failures", attrs...)
	default:
		slog.Info("task complete", attrs...)
	}
}

func (a *Agent) executeTask(message *types.Message) {

	slog.Info("executing task", slog.String("task_id", message.TaskId), slog.String("agent_id", a.id))

	a.publish("task ack", &types.Message{
		Type:      types.MessageTypeTaskAck,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	})

	started := time.Now()
	result, structured, err := a.runTask(message)
	logTaskOutcome(message.TaskId, a.id, time.Since(started), structured, err)

	resultMessage := &types.Message{
		Type:      types.MessageTypeTaskResult,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	}

	resultMessage.Payload = types.MustPayload(resultPayload(result, structured, err))

	a.publish("task result", resultMessage)

	// Hand the converge's peak heap back to the operating system.
	//
	// A converge is the only bursty thing this process does: it decodes a
	// desired state, walks every resource, and builds a report, then sits idle
	// until its next interval - half an hour, by default. Go's collector frees
	// that heap but keeps the address space, so an agent's resident size settles
	// at its worst converge rather than at what it needs between them. Measured
	// on this fleet: 30.5 MB on the host running 38 resources against 23.7 MB on
	// the one running 34, after comparable uptime, which is a footprint tracking
	// peak work rather than steady state.
	//
	// Deliberately here rather than on a timer: this is the one moment the
	// process is known to be finished with a large allocation, so the scavenge
	// is both cheap and useful. It is a stop-the-world pass, which is why it does
	// not go anywhere near the heartbeat or the message loop - the task is
	// already reported by this point and nothing is waiting on the agent.
	debug.FreeOSMemory()
}

// runTask executes one task, returning its flat text, whatever structured
// result it produced (a converge report, a query's rows; a shell command has
// none), and any failure. The three are independent: a converge can fail *and*
// report.
//
// The structured half is `any` rather than a StateReport because a task type
// that answers a question carries a different shape from one that converges, and
// both ride the same field - which is what phase 13's `report` column was left
// open for.
func (a *Agent) runTask(message *types.Message) (string, any, error) {

	// Decoded into a shape that keeps the payload as bytes. A converge's state
	// is the largest thing this process handles and the thing it hashes, and
	// decoding it into maps here only to re-encode it there was most of the
	// allocation on the path documented as a hash compare.
	var envelope struct {
		TaskType string          `json:"task_type"`
		Payload  json.RawMessage `json:"payload"`
	}
	if err := message.DecodePayload(&envelope); err != nil {
		return "", nil, fmt.Errorf("malformed task payload: %w", err)
	}
	if envelope.TaskType == "" {
		return "", nil, fmt.Errorf("task is missing a task_type")
	}
	if len(envelope.Payload) == 0 {
		return "", nil, fmt.Errorf("task is missing a payload")
	}

	return executeTaskType(envelope.TaskType, envelope.Payload)
}

// executeTaskType is what a task type actually does, separated from where the
// task came from.
//
// It is package-level and takes no Agent because the connected agent is not the
// only caller any more: the one-shot `task` mode runs the same switch for an
// agentless host over ssh, which is what makes `package`, `service`, `file` and
// `query` on an ssh_host the same code an agent runs rather than a second
// implementation that can disagree with it. None of these ever needed the
// receiver - a shell command and a package install are host operations, not
// connection operations.
//
// Its own type rather than a `shell` running `reboot`, because the
// connection dies mid-command and a failed task cannot be told apart from a
// reboot that worked. See reboot.go. A structured query answers a question
// rather than taking an action, so its data rides the same structured field
// a converge report does.
func executeTaskType(taskType string, raw json.RawMessage) (string, any, error) {

	// The converge decodes its own payload, so the state inside it stays as the
	// bytes that arrived: that is what makes the fast path's hash a hash of what
	// was sent rather than of a re-serialisation, and what stops a map tree of
	// the whole desired state being built for a no-op.
	if taskType == "state" {
		report, err := applyState(raw)
		return report.Text, &report, err
	}

	// Everything else reads a few named fields, so a map is the right shape and
	// these payloads are small.
	payload := map[string]interface{}{}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return "", nil, fmt.Errorf("malformed %s payload: %w", taskType, err)
	}

	switch taskType {
	case "ping":
		return "pong", nil, nil
	case "shell":
		command, ok := payload["command"].(string)
		if !ok {
			return "", nil, fmt.Errorf("shell task is missing a command")
		}
		// Every branch below that can touch the host forgets the clean-state
		// marker first.
		//
		// The marker is a claim that the host matches the state it last
		// converged, and these tasks - reachable from `konfig run` and from the
		// agent's task API - are exactly the things that can make that claim
		// false without the desired state changing a byte. A shell command that
		// stops a managed service, or a file task that rewrites a managed path,
		// left the agent still asserting it was converged, so the next fast
		// dispatch no-opped over drift konfig had caused itself.
		//
		// Before the work rather than after, because a task that fails partway
		// has still mutated the host.
		cleanStateHash.reset()
		text, err := runShellCommand(command)
		return text, nil, err
	case "file":
		cleanStateHash.reset()
		text, err := applyFile(payload)
		return text, nil, err
	case "file_read":
		// Reads nothing back into the host, so the marker still holds.
		text, err := readFile(payload)
		return text, nil, err
	case "package":
		cleanStateHash.reset()
		text, err := applyPackage(payload)
		return text, nil, err
	case "service":
		cleanStateHash.reset()
		text, err := applyService(payload)
		return text, nil, err
	case "reboot":
		cleanStateHash.reset()
		text, err := applyReboot(payload)
		return text, nil, err
	case "query":
		text, result, err := runQuery(payload)
		if err != nil {
			return "", nil, err
		}
		return text, result, nil
	default:
		return "", nil, fmt.Errorf("unknown task type: %s", taskType)
	}
}

// runShellCommand backs the fleet `command` function. It runs under the same
// deadline as everything else the agent execs, which matters most here: this is
// the one exec a single operator mistake reaches every host with, and an
// unbounded one wedged every agent in the fleet at once.
func runShellCommand(command string) (string, error) {

	output, err := runCommandOutput("sh", "-c", command)
	return string(output), err
}

// newLogger builds the JSON slog logger, taking the level from LOG_LEVEL
// (debug|info|warn|error, default info).
func newLogger(level string) *slog.Logger {
	var parsedLevel slog.Level
	if err := parsedLevel.UnmarshalText([]byte(level)); err != nil {
		parsedLevel = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsedLevel}))
}

// Run is the agent binary's entry point, returning the process exit code.
//
// It returns rather than calling os.Exit so that `defer messageBus.Close()`
// below actually runs: os.Exit skips deferred calls, so the old shape dropped
// the NATS connection on the floor on every error path.
// The one-shot subcommands - converge a pushed state, run one ad-hoc task (both
// the agentless applier), or print facts - exit without ever connecting to
// NATS. Otherwise the agent id defaults to the hostname, so an agent keeps its
// identity, and its desired state, across restarts.
//
// Identity is a keypair generated on first boot and exchanged once for a
// credential of its own; everything after that presents the credential rather
// than the organisation's enrolment token, which stops being usable as this
// agent's credential the moment enrolment succeeds. Enrolment failing is not
// fatal: the agent carries on with the configured token, exactly as it behaved
// before identity existed. The clean-state marker lives beside the identity
// key, so an agent that restarts - or a host that reboots, or a fleet that just
// upgraded its agent through a converge - comes back on the converge fast path
// instead of full-passing; it is keyed on this binary's build, so an upgraded
// agent deliberately converges in full once (see stateHashCache). The file
// source lets `source = "konfig://..."` resources fetch content by hash from
// the controlplane over NATS request/reply, cached locally, and the beacon
// manager watches what the desired state configures and emits beacon events
// back.
// defaultGCPercent is the collector's growth target for the agent.
//
// Go's default of 100 lets the heap double before collecting, which is the right
// trade for a server spending its life allocating and a poor one for a process
// that converges for a few seconds and then idles for half an hour. Fifty
// collects twice as often against a heap that is small either way, and buys back
// resident size on a host whose real work belongs to whatever the fleet is there
// to run.
//
// GOGC in the environment always wins: the runtime has already applied it by the
// time this runs, and an operator who set it has an opinion about a specific
// host that a default cannot have.
const defaultGCPercent = 50

func Run(args []string) int {

	slog.SetDefault(newLogger(os.Getenv("LOG_LEVEL")))

	if strings.TrimSpace(os.Getenv("GOGC")) == "" {
		debug.SetGCPercent(defaultGCPercent)
	}

	if len(args) > 0 {
		switch args[0] {
		case "apply":
			return runApply(args[1:])
		case "task":
			return runOneShotTask(args[1:])
		case "facts":
			return runFacts()
		case "version", "--version":
			return runVersion(args[1:])
		}
	}

	hostname, _ := os.Hostname()

	agentId := os.Getenv("AGENT_ID")
	if agentId == "" {
		agentId = hostname
	}

	agentName := os.Getenv("AGENT_NAME")
	if agentName == "" {
		agentName = hostname
	}

	natsURL := os.Getenv("NATS_URL")
	if natsURL == "" {
		natsURL = defaultNatsURL
	}

	agentToken := os.Getenv("AGENT_TOKEN")

	// The build goes in the log before anything can fail, so a fleet mid-rollout
	// can be told apart and a host that dies during startup still says what it
	// was. agentBuild() is the same string the converged-state marker is keyed
	// on, so a marker discarded for a build mismatch can be matched to the line
	// that names the build that discarded it.
	build := version.Current()
	slog.Info("starting agent",
		slog.String("agent_id", agentId),
		slog.String("agent_name", agentName),
		slog.String("version", build.Version),
		slog.String("commit", build.Commit),
		slog.String("build", agentBuild()))

	messageBus, err := messagebus.NewNamedMessageBus(natsURL, "konfig-agent "+agentName)
	if err != nil {
		slog.Error("connecting to nats failed", slog.Any("error", err))
		return 1
	}
	defer messageBus.Close()

	// A successful connection was silent, so "no output" meant either "not
	// started" or "started fine" and an operator could not tell which. The URL
	// carries the bus credential as userinfo, so it is redacted the same way the
	// reconnect handler redacts it.
	slog.Info("message bus connected", slog.String("url", messageBus.ConnectedURL()))

	self := loadIdentity()
	self.enrol(messageBus, agentId, agentName, agentToken)

	// Read live rather than copied, so a credential issued by the retry below is
	// the one presented from then on.
	token := self.tokenSource(agentToken)

	cleanStateHash.persistIn(self.dir)

	activeFileSource = newFileSource(messageBus, token)

	activeBeacons = newBeaconManager(messageBus, agentId, token)

	agent := NewAgent(agentId, agentName, token, messageBus)

	panics.Go("beacons", activeBeacons.start)

	// Enrolment gets one attempt at startup and then keeps trying, because the
	// way it fails is that the controlplane is a few seconds behind the broker -
	// and an agent that gave up stayed on the organisation's shared token for the
	// life of the process.
	if !self.enrolled() {
		slog.Warn("running on the organisation's enrolment token; retrying for a credential of this agent's own",
			slog.String("agent_id", agentId))
		panics.Go("enrolment retry", func() {
			self.keepEnrolling(messageBus, agentId, agentName, agentToken, agent.stop)
		})
	}
	if err := agent.Start(); err != nil {
		slog.Error("running agent failed", slog.Any("error", err))
		return 1
	}

	return 0
}
