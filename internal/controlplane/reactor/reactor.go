// Package reactor turns fleet events into fleet actions.
//
// A beacon watches one condition on a host and emits an event when it changes; a
// reactor matches that event and converges the host, runs a function on it, or
// posts to a webhook, with no human in the loop. The engine subscribes to the
// whole event stream and fires every reactor in the event's organisation whose
// pattern matches.
//
// Two things here exist only to stop the loop running away. The cooldown is a
// per-reactor-per-agent backstop: a reactor that converges on a state result
// produces a state result, and without it that spins at bus speed. The
// reactor-category exclusion in Handle is the same hazard one level up - a
// reactor declared with no category matches everything, including its own fired
// event, and a webhook action carries no cooldown to slow it.
package reactor

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Cooldown is the minimum interval between converge/run firings of the same
// reactor for the same agent.
const Cooldown = 5 * time.Second

// Attempts is how many times a reactor webhook is tried before it is given up
// on, and Backoff the waits between them. Three attempts over a few seconds
// covers a sink restarting or briefly rate-limiting, which is the common case;
// anything longer belongs to the sink's own alerting rather than to a retry loop
// holding a goroutine open.
const Attempts = 3

var Backoff = []time.Duration{time.Second, 3 * time.Second}

// SignatureEnv holds the shared secret reactor webhooks are signed with. Unset
// means unsigned.
const SignatureEnv = "REACTOR_WEBHOOK_SECRET"

// Fleet is what firing a reactor asks of the rest of the controlplane. A reactor
// decides *that* an agent should converge or run something; how that reaches the
// agent is not its business, which is what keeps the matching and cooldown logic
// here testable without a message bus or a database behind it.
type Fleet interface {
	// EmitEvent publishes a fleet event (reactor.fired).
	EmitEvent(category, name, agentId string, organisationId uuid.UUID, data map[string]interface{})

	// JobForTrigger records a one-agent job for automated work and returns its
	// id, so a reactor's converge is discoverable in /jobs like an operator's.
	// Returns "" when it could not be recorded, which must not stop the work.
	JobForTrigger(ctx context.Context, organisationId uuid.UUID, function, trigger, agentId string) string

	// ConvergeForJob converges one agent under a job id, with the full check
	// pass: a reactor fires to fix something now.
	ConvergeForJob(ctx context.Context, agentId, jobId string)

	// DispatchFunction resolves a fan-out function and dispatches it to one agent
	// under a job id.
	DispatchFunction(ctx context.Context, agentId, jobId, function string, args map[string]interface{}) error

	// ObserveReactorFire records one action's outcome: "fired", "cooldown" or
	// "failed". Without it the whole autonomous loop had no numbers, so a
	// flapping beacon converging a host every five minutes and a reactor that had
	// silently stopped firing looked identical from outside.
	ObserveReactorFire(outcome string)
}

// fireWorkers bounds how many reactor actions run at once.
//
// Handle is the subscriber for the whole event stream, and it used to start a
// goroutine per matched reactor with nothing limiting them. A fleet-wide
// converge emits a state.result per host, so a reactor matching that category
// across a thousand agents started a thousand goroutines at bus speed - each one
// a webhook POST holding a connection, or a converge, with up to four seconds of
// backoff sleep inside it. The bound turns a burst into a queue.
const fireWorkers = 8

// webhookWorkers bounds concurrent webhook deliveries, separately from the rest.
//
// A delivery holds its slot for up to 34 seconds in the worst case - three
// ten-second client timeouts plus the backoff sleeps between them - and on one
// shared semaphore eight deliveries to a single dead sink stalled every converge
// reactor in every organisation until they drained. A slow third party is now a
// slow third party rather than a fleet-wide reactor outage.
const webhookWorkers = 4

// Engine fires reactors on matching events.
type Engine struct {
	db    *sql.DB
	audit audit.Recorder
	fleet Fleet

	// fires limits concurrent actions. Buffered to fireWorkers and acquired by
	// send, so a firing beyond the limit waits for a running one to finish
	// rather than being dropped: a reactor that does not fire is a converge that
	// did not happen.
	fires chan struct{}

	// webhooks is the webhook half of that bound, kept separate so an
	// unreachable sink cannot starve the actions that change hosts.
	webhooks chan struct{}

	// fired debounces every action per reactor+agent.
	mu    sync.Mutex
	fired map[string]time.Time
}

// NewEngine returns an engine reading reactors from db.
func NewEngine(db *sql.DB, recorder audit.Recorder, fleet Fleet) *Engine {
	return &Engine{
		db:       db,
		audit:    recorder,
		fleet:    fleet,
		fires:    make(chan struct{}, fireWorkers),
		webhooks: make(chan struct{}, webhookWorkers),
		fired:    map[string]time.Time{},
	}
}

// Handle fires every reactor in the event's organisation whose pattern matches
// the event. It is the subscriber for the whole event stream.
// A reactor firing is itself fleet activity worth seeing: without the emitted
// event an automated action is invisible on the stream the reactor engine reads,
// and "what restarted traefik forty times last week" has no answer. It is never
// emitted for a reactor-category trigger, because a reactor declared with no
// category matches everything, so it would match its own fired event and loop at
// bus speed - and a webhook action carries no cooldown to slow it.
func (e *Engine) Handle(ctx context.Context, event *types.Event) {

	if e.db == nil || event.OrgId == "" {
		return
	}

	organisationId, err := uuid.Parse(event.OrgId)
	if err != nil {
		return
	}

	reactors, err := queries.MatchReactors(ctx, e.db, organisationId, event.Category, event.Name)
	if err != nil {
		slog.Error("reactor match failed", slog.Any("error", err))
		return
	}

	for _, reactor := range reactors {
		if event.Category != "reactor" {
			e.fleet.EmitEvent("reactor", "fired", event.AgentId, organisationId, map[string]interface{}{
				"reactor":          reactor.Name,
				"reactor_id":       reactor.Id.String(),
				"action":           reactor.Action,
				"trigger_category": event.Category,
				"trigger_event":    event.Name,
				"trigger_id":       event.Id,
			})
		}
		fire := reactor
		// The slot is taken before the goroutine, not inside it.
		//
		// Acquiring after the `go` bounded the concurrent *work* but not the
		// goroutines waiting to do it, so a burst parked an unbounded number of
		// them - each holding a converge that was already stale by the time its
		// slot came free.
		slot := e.slotFor(fire.Action)
		slot <- struct{}{}
		go func() {
			defer panics.Guard("reactor " + fire.Name)
			defer func() { <-slot }()
			e.Fire(ctx, fire, event)
		}()
	}
}

// Fire runs a matched reactor's action against the agent the event names.
// Automated work is the least likely to be remembered afterwards, so it is the
// most worth attributing: an incident review asks what converged this host at
// 03:00, and the answer is a rule and the event that tripped it, not a person.
// The work gets a job of its own so an automated fleet action is discoverable in
// /jobs like an operator's - before this it dispatched with an empty job id, and
// forty converged hosts left forty loose task rows with no record that one rule
// caused them. The audit entry names the function and never its args, which can
// carry a command line.
func (e *Engine) Fire(ctx context.Context, reactor types.Reactor, event *types.Event) {

	switch reactor.Action {
	case types.ReactorActionConverge:
		if event.AgentId == "" {
			return
		}
		if !e.Allow(reactor.Id.String(), event.AgentId) {
			e.fleet.ObserveReactorFire("cooldown")
			return
		}
		e.fleet.ObserveReactorFire("fired")
		slog.Info("reactor converging agent", slog.String("reactor", reactor.Name), slog.String("agent_id", event.AgentId), slog.String("category", event.Category), slog.String("event", event.Name))
		e.audit.Machine(ctx, reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			types.AuditAgentConverge, event.AgentId,
			map[string]interface{}{"category": event.Category, "event": event.Name})
		jobId := e.fleet.JobForTrigger(ctx, reactor.OrganisationId, "converge", "reactor "+reactor.Name, event.AgentId)
		e.fleet.ConvergeForJob(ctx, event.AgentId, jobId)

	case types.ReactorActionRun:
		if event.AgentId == "" {
			return
		}
		if !e.Allow(reactor.Id.String(), event.AgentId) {
			e.fleet.ObserveReactorFire("cooldown")
			return
		}
		e.fleet.ObserveReactorFire("fired")
		slog.Info("reactor running function", slog.String("reactor", reactor.Name), slog.String("function", reactor.Function), slog.String("agent_id", event.AgentId))
		e.audit.Machine(ctx, reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			audit.ActionFor(reactor.Function), event.AgentId,
			map[string]interface{}{"function": reactor.Function, "category": event.Category, "event": event.Name})
		jobId := e.fleet.JobForTrigger(ctx, reactor.OrganisationId, reactor.Function, "reactor "+reactor.Name, event.AgentId)
		if err := e.fleet.DispatchFunction(ctx, event.AgentId, jobId, reactor.Function, reactor.Args); err != nil {
			e.fleet.ObserveReactorFire("failed")
			slog.Error("reactor dispatch failed", slog.String("reactor", reactor.Name), slog.Any("error", err))
		}

	case types.ReactorActionWebhook:
		// Webhooks are debounced like everything else.
		//
		// Fire gated converge and run on Allow and sent webhooks straight
		// through, so the one action that reaches outside the deployment was the
		// one with no rate limit on it - and a flapping beacon meant a POST per
		// flap at somebody else's endpoint. The package doc named this hazard and
		// then did not guard it.
		//
		// Keyed on the event's agent where there is one, and on the reactor alone
		// for a fleet-wide event, so a webhook with no agent is still debounced
		// rather than falling through the key.
		target := event.AgentId
		if target == "" {
			target = "fleet"
		}
		if !e.Allow(reactor.Id.String(), target) {
			e.fleet.ObserveReactorFire("cooldown")
			return
		}
		e.fleet.ObserveReactorFire("fired")
		e.PostWebhook(reactor, event)
	}
}

// slotFor picks the semaphore an action waits on.
func (e *Engine) slotFor(action string) chan struct{} {
	if action == types.ReactorActionWebhook {
		return e.webhooks
	}
	return e.fires
}

// Allow reports whether a reactor may fire for an agent now, enforcing the
// per-reactor+agent cooldown.
func (e *Engine) Allow(reactorId, agentId string) bool {

	e.mu.Lock()
	defer e.mu.Unlock()

	if e.fired == nil {
		e.fired = map[string]time.Time{}
	}

	key := reactorId + ":" + agentId
	now := time.Now()
	if last, ok := e.fired[key]; ok && now.Sub(last) < Cooldown {
		return false
	}
	e.fired[key] = now

	// An entry older than the cooldown can never refuse anything again, so
	// keeping it only grows the map. Without this the ledger accumulated one
	// entry per reactor per agent the engine has ever fired for and never
	// released any of them, which on a long-running controlplane is a table of
	// every pairing that has ever happened held for the life of the process.
	//
	// Swept here rather than on a ticker: this is the only writer, the map is
	// already locked, and a map that is not being written to is not growing.
	for pairing, when := range e.fired {
		if now.Sub(when) >= Cooldown {
			delete(e.fired, pairing)
		}
	}

	return true
}

// PostWebhook delivers an event to a reactor's webhook.
//
// The response status used to be ignored entirely, so a sink returning 500 was
// indistinguishable from success: konfig's flagship pattern ended at a POST it
// never checked. The status is read now, a failure is retried with backoff, and
// the body is signed when a secret is configured, so a receiver can tell an
// event from konfig apart from anything else that can reach its URL.
// The HMAC is over the exact bytes sent, so a receiver verifies the payload it
// got rather than a re-serialisation of it. A 4xx is the sink rejecting this
// event and retrying would send it the same thing again, so only 5xx and
// transport failures are worth another attempt.
// webhookClient is shared by every delivery.
//
// A client per call meant a Transport per call, and a Transport is what owns the
// connection pool - so every webhook opened a fresh TCP connection, and its
// idle connection was thrown away with the client rather than reused by the next
// delivery. A reactor firing across a fleet is exactly the case where keep-alive
// matters.
//
// The explicit timeout is kept for the reason the original had one: http
// .DefaultClient has none, so a sink that accepts a connection and never answers
// would hold a reactor goroutine forever.
var webhookClient = &http.Client{Timeout: 10 * time.Second}

func (e *Engine) PostWebhook(reactor types.Reactor, event *types.Event) {

	data, err := json.Marshal(event)
	if err != nil {
		return
	}

	for attempt := 0; attempt < Attempts; attempt++ {

		if attempt > 0 {
			time.Sleep(Backoff[attempt-1])
		}

		request, err := http.NewRequest(http.MethodPost, reactor.WebhookURL, bytes.NewReader(data))
		if err != nil {
			slog.Error("reactor webhook url is unusable",
				slog.String("reactor", reactor.Name), slog.Any("error", safeWebhookError(err)))
			return
		}
		request.Header.Set("Content-Type", "application/json")
		if secret := os.Getenv(SignatureEnv); secret != "" {
			mac := hmac.New(sha256.New, []byte(secret))
			mac.Write(data)
			request.Header.Set("X-Konfig-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
		}

		response, err := webhookClient.Do(request)
		if err != nil {
			slog.Error("reactor webhook failed",
				slog.String("reactor", reactor.Name), slog.String("url", safeWebhookURL(reactor.WebhookURL)),
				slog.Int("attempt", attempt+1), slog.Any("error", safeWebhookError(err)))
			continue
		}
		status := response.StatusCode
		// Drained before closing: a response body left unread is a connection the
		// transport cannot put back in the pool, which would undo the shared client
		// above. Reactor responses are status-only, so this is nearly always a
		// no-op that keeps the connection alive.
		io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
		response.Body.Close()

		if status < 400 {
			return
		}
		if status < 500 {
			slog.Error("reactor webhook rejected",
				slog.String("reactor", reactor.Name), slog.Int("status", status))
			return
		}
		slog.Warn("reactor webhook returned an error status",
			slog.String("reactor", reactor.Name), slog.Int("status", status), slog.Int("attempt", attempt+1))
	}

	slog.Error("reactor webhook gave up",
		slog.String("reactor", reactor.Name), slog.Int("attempts", Attempts))
}

// safeWebhookURL is a webhook's scheme and host, with the path, query and any
// userinfo dropped.
//
// A webhook URL is a capability rather than an address: anyone holding
// hooks.slack.com/services/T.../B.../<secret> can post to that channel, and the
// same is true of Discord and Teams. It was being written to the log in full on
// every failed delivery, at error, once per retry - so a flaky endpoint wrote
// the credential repeatedly. Scheme and host say where a delivery went, which is
// what an operator needs; the rest is what lets somebody else send one.
//
// The same reasoning is already applied to the bus URL in messagebus and to a
// git remote in gitsync; this was the site that had not adopted it.
func safeWebhookURL(raw string) string {

	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return "(unparseable)"
	}
	return parsed.Scheme + "://" + parsed.Host
}

// safeWebhookError unwraps the *url.Error that net/http wraps every transport
// failure in.
//
// Dropping the url attribute above is not enough on its own: url.Error's own
// message embeds the full request URL, so the credential travelled in the error
// even when it no longer travelled in the field beside it.
func safeWebhookError(err error) error {

	var wrapped *url.Error
	if errors.As(err, &wrapped) {
		return wrapped.Err
	}
	return err
}
