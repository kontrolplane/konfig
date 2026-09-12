package agent

import (
	"fmt"
	"log/slog"
	"math/rand"
	"os"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	defaultNatsURL    = "nats://localhost:4222"
	heartbeatInterval = 10 * time.Second
	// heartbeatJitter spreads heartbeats across the fleet so agents that started
	// or reconnected together do not all beat on the same tick: a thundering herd
	// of writes on the controlplane and its database. Each interval is the base
	// plus a random fraction of this, and a one-time startup offset desyncs the
	// initial phase. note: jitter, not a controlplane-assigned schedule; add
	// central pacing only if a measured fleet still spikes.
	heartbeatJitter = 3 * time.Second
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
	token      string
	messageBus *messagebus.MessageBus

	// What the controlplane is believed to hold, and when it was last sent in
	// full. Guarded because the heartbeat loop is not the only writer: a
	// facts_request arrives on the subscription goroutine and answers from
	// there. Both zero at start, so the first beat of a fresh process always
	// carries facts: registration must not wait for a resend window.
	factsMutex      sync.Mutex
	sentFingerprint string
	sentAt          time.Time
}

// NewAgent creates an agent that communicates over the given message bus. The
// token, when non-empty, is sent with register and heartbeat messages so the
// controlplane can reject agents that do not share the secret.
func NewAgent(id, name, token string, messageBus *messagebus.MessageBus) *Agent {
	return &Agent{
		id:         id,
		name:       name,
		token:      token,
		messageBus: messageBus,
	}
}

// Start subscribes to controlplane messages, registers the agent, and blocks while heartbeating.
func (a *Agent) Start() error {

	slog.Info("starting agent", slog.String("agent_id", a.id))

	err := a.messageBus.SubscribeAgent(a.id, a.handleMessage)
	if err != nil {
		return err
	}

	a.register()

	go a.heartbeat()

	select {}
}

func (a *Agent) register() {

	message := &types.Message{
		Type:    types.MessageTypeRegister,
		AgentId: a.id,
		Payload: map[string]interface{}{
			"name":  a.name,
			"token": a.token,
			"facts": collectFacts(),
		},
		Timestamp: time.Now(),
	}

	a.messageBus.PublishToControlplane(message)
}

// heartbeat reports this agent to the controlplane on a fixed interval, after a
// one-time random phase offset in [0, interval) so agents that booted together
// - a fleet deploy, or all of them reconnecting after a controlplane restart -
// do not all land on the same tick.
func (a *Agent) heartbeat() {

	time.Sleep(time.Duration(rand.Int63n(int64(heartbeatInterval))))

	for {
		a.sendHeartbeat(false)
		time.Sleep(heartbeatDelay())
	}
}

// sendHeartbeat publishes one beat. force carries the whole fact map regardless
// of what the controlplane is believed to hold, which is what answers a
// facts_request.
func (a *Agent) sendHeartbeat(force bool) {

	a.messageBus.PublishToControlplane(&types.Message{
		Type:      types.MessageTypeHeartbeat,
		AgentId:   a.id,
		Payload:   a.heartbeatPayload(force),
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
		"token":        a.token,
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

func (a *Agent) handleMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeTask:
		a.executeTask(message)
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
func (a *Agent) executeTask(message *types.Message) {

	slog.Info("executing task", slog.String("task_id", message.TaskId))

	a.messageBus.PublishToControlplane(&types.Message{
		Type:      types.MessageTypeTaskAck,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	})

	result, structured, err := a.runTask(message)

	resultMessage := &types.Message{
		Type:      types.MessageTypeTaskResult,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	}

	payload := map[string]interface{}{}
	if result != "" {
		payload["result"] = result
	}
	if err != nil {
		payload["error"] = err.Error()
	}
	if structured != nil {
		payload["report"] = structured
	}
	resultMessage.Payload = payload

	a.messageBus.PublishToControlplane(resultMessage)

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

	taskData, ok := message.Payload.(map[string]interface{})
	if !ok {
		return "", nil, fmt.Errorf("malformed task payload")
	}

	taskType, ok := taskData["task_type"].(string)
	if !ok {
		return "", nil, fmt.Errorf("task is missing a task_type")
	}

	payload, ok := taskData["payload"].(map[string]interface{})
	if !ok {
		return "", nil, fmt.Errorf("task is missing a payload")
	}

	return executeTaskType(taskType, payload)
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
func executeTaskType(taskType string, payload map[string]interface{}) (string, any, error) {

	switch taskType {
	case "ping":
		return "pong", nil, nil
	case "shell":
		command, ok := payload["command"].(string)
		if !ok {
			return "", nil, fmt.Errorf("shell task is missing a command")
		}
		text, err := runShellCommand(command)
		return text, nil, err
	case "file":
		text, err := applyFile(payload)
		return text, nil, err
	case "file_read":
		text, err := readFile(payload)
		return text, nil, err
	case "package":
		text, err := applyPackage(payload)
		return text, nil, err
	case "service":
		text, err := applyService(payload)
		return text, nil, err
	case "reboot":
		text, err := applyReboot(payload)
		return text, nil, err
	case "state":
		report, err := applyState(payload)
		return report.Text, &report, err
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

	messageBus, err := messagebus.NewNamedMessageBus(natsURL, "konfig-agent "+agentName)
	if err != nil {
		slog.Error("connecting to nats failed", slog.Any("error", err))
		return 1
	}
	defer messageBus.Close()

	self := loadIdentity()
	self.enrol(messageBus, agentId, agentName, agentToken)
	token := self.token(agentToken)

	cleanStateHash.persistIn(self.dir)

	activeFileSource = newFileSource(messageBus, token)

	activeBeacons = newBeaconManager(messageBus, agentId, token)
	go activeBeacons.start()

	agent := NewAgent(agentId, agentName, token, messageBus)
	if err := agent.Start(); err != nil {
		slog.Error("running agent failed", slog.Any("error", err))
		return 1
	}

	return 0
}
