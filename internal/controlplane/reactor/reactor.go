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
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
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
	JobForTrigger(organisationId uuid.UUID, function, trigger, agentId string) string

	// ConvergeForJob converges one agent under a job id, with the full check
	// pass: a reactor fires to fix something now.
	ConvergeForJob(agentId, jobId string)

	// DispatchFunction resolves a fan-out function and dispatches it to one agent
	// under a job id.
	DispatchFunction(agentId, jobId, function string, args map[string]interface{}) error
}

// Engine fires reactors on matching events.
type Engine struct {
	db    *sql.DB
	audit audit.Recorder
	fleet Fleet

	// fired debounces converge/run actions per reactor+agent.
	mu    sync.Mutex
	fired map[string]time.Time
}

// NewEngine returns an engine reading reactors from db.
func NewEngine(db *sql.DB, recorder audit.Recorder, fleet Fleet) *Engine {
	return &Engine{
		db:    db,
		audit: recorder,
		fleet: fleet,
		fired: map[string]time.Time{},
	}
}

// Handle fires every reactor in the event's organisation whose pattern matches
// the event. It is the subscriber for the whole event stream.
func (e *Engine) Handle(event *types.Event) {

	if e.db == nil || event.OrgId == "" {
		return
	}

	organisationId, err := uuid.Parse(event.OrgId)
	if err != nil {
		return
	}

	reactors, err := queries.MatchReactors(e.db, organisationId, event.Category, event.Name)
	if err != nil {
		slog.Error("reactor match failed", slog.Any("error", err))
		return
	}

	for _, reactor := range reactors {
		// A reactor firing is itself fleet activity worth seeing: without this, an
		// automated action is invisible on the stream the reactor engine reads, and
		// "what restarted traefik forty times last week" has no answer.
		//
		// Never emitted for a reactor-category trigger. A reactor declared with no
		// category matches everything, so it would match its own fired event and
		// loop at bus speed - and a webhook action carries no cooldown to slow it.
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
		go e.Fire(reactor, event)
	}
}

// Fire runs a matched reactor's action against the agent the event names.
func (e *Engine) Fire(reactor types.Reactor, event *types.Event) {

	switch reactor.Action {
	case types.ReactorActionConverge:
		if event.AgentId == "" || !e.Allow(reactor.Id.String(), event.AgentId) {
			return
		}
		slog.Info("reactor converging agent", slog.String("reactor", reactor.Name), slog.String("agent_id", event.AgentId), slog.String("category", event.Category), slog.String("event", event.Name))
		// Automated work is the work least likely to be remembered afterwards, so
		// it is the work most worth attributing: an incident review asks what
		// converged this host at 03:00, and the answer is a rule and the event
		// that tripped it, not a person.
		e.audit.Machine(reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			types.AuditAgentConverge, event.AgentId,
			map[string]interface{}{"category": event.Category, "event": event.Name})
		// A reactor's work gets a job of its own, so an automated fleet action is
		// discoverable in /jobs like an operator's. Before this it dispatched with
		// an empty job id: forty converged hosts left forty loose task rows and no
		// record that one rule caused them.
		jobId := e.fleet.JobForTrigger(reactor.OrganisationId, "converge", "reactor "+reactor.Name, event.AgentId)
		e.fleet.ConvergeForJob(event.AgentId, jobId)

	case types.ReactorActionRun:
		if event.AgentId == "" || !e.Allow(reactor.Id.String(), event.AgentId) {
			return
		}
		slog.Info("reactor running function", slog.String("reactor", reactor.Name), slog.String("function", reactor.Function), slog.String("agent_id", event.AgentId))
		// The function, never its args: a reactor's args can carry a command line.
		e.audit.Machine(reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			audit.ActionFor(reactor.Function), event.AgentId,
			map[string]interface{}{"function": reactor.Function, "category": event.Category, "event": event.Name})
		jobId := e.fleet.JobForTrigger(reactor.OrganisationId, reactor.Function, "reactor "+reactor.Name, event.AgentId)
		if err := e.fleet.DispatchFunction(event.AgentId, jobId, reactor.Function, reactor.Args); err != nil {
			slog.Error("reactor dispatch failed", slog.String("reactor", reactor.Name), slog.Any("error", err))
		}

	case types.ReactorActionWebhook:
		e.PostWebhook(reactor, event)
	}
}

// Allow reports whether a converge/run reactor may fire for an agent now,
// enforcing the per-reactor+agent cooldown.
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
	return true
}

// PostWebhook delivers an event to a reactor's webhook.
//
// The response status used to be ignored entirely, so a sink returning 500 was
// indistinguishable from success: konfig's flagship pattern ended at a POST it
// never checked. The status is read now, a failure is retried with backoff, and
// the body is signed when a secret is configured, so a receiver can tell an
// event from konfig apart from anything else that can reach its URL.
func (e *Engine) PostWebhook(reactor types.Reactor, event *types.Event) {

	data, err := json.Marshal(event)
	if err != nil {
		return
	}

	client := &http.Client{Timeout: 10 * time.Second}

	for attempt := 0; attempt < Attempts; attempt++ {

		if attempt > 0 {
			time.Sleep(Backoff[attempt-1])
		}

		request, err := http.NewRequest(http.MethodPost, reactor.WebhookURL, bytes.NewReader(data))
		if err != nil {
			slog.Error("reactor webhook url is unusable", slog.String("reactor", reactor.Name), slog.Any("error", err))
			return
		}
		request.Header.Set("Content-Type", "application/json")
		// HMAC over the exact bytes sent, so a receiver verifies the payload it
		// got rather than a re-serialisation of it.
		if secret := os.Getenv(SignatureEnv); secret != "" {
			mac := hmac.New(sha256.New, []byte(secret))
			mac.Write(data)
			request.Header.Set("X-Konfig-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
		}

		response, err := client.Do(request)
		if err != nil {
			slog.Error("reactor webhook failed",
				slog.String("reactor", reactor.Name), slog.String("url", reactor.WebhookURL),
				slog.Int("attempt", attempt+1), slog.Any("error", err))
			continue
		}
		status := response.StatusCode
		response.Body.Close()

		if status < 400 {
			return
		}
		// 4xx is the sink rejecting this event: retrying sends it the same thing
		// again, so only 5xx and transport failures are worth another attempt.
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
