package controlplane

import (
	"context"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The controlplane's side of reactor.Fleet: what firing a reactor asks of the
// rest of the controlplane.
//
// A reactor decides *that* an agent should converge or run something. How that
// reaches the agent - which job it belongs to, which dispatch mode it uses, how
// a function name becomes a task payload - is the controlplane's, which is what
// lets the matching and cooldown logic be tested without a bus behind it.

// startReactorEngine subscribes the controlplane to the fleet event stream so
// stored reactors can fire on matching events. It runs only in auth mode, where
// reactors (org-scoped, postgres-backed) exist.
func (cp *Controlplane) startReactorEngine() error {
	// Queued, so each event is handled by one controlplane rather than by all of
	// them: a reactor fires once per fleet, and the cooldown that would otherwise
	// dedupe a double fire is per-process state.
	_, err := cp.messageBus.SubscribeEventsQueued("events.>", func(event *types.Event) {
		cp.reactors.Handle(cp.ctx, event)
	})
	return err
}

// JobForTrigger records a one-agent job for a reactor's work, so an automated
// fleet action is discoverable in /jobs like an operator's.
func (cp *Controlplane) JobForTrigger(ctx context.Context, organisationId uuid.UUID, function, trigger, agentId string) string {
	return cp.jobForTrigger(ctx, organisationId, function, trigger, agentId)
}

// ConvergeForJob converges one agent under a job id. Always the full check pass:
// a reactor fires to fix something now, so it must not take the fast path that
// skips checking a state the agent already converged clean.
func (cp *Controlplane) ConvergeForJob(ctx context.Context, agentId, jobId string) {
	cp.convergeForJob(ctx, agentId, dispatchFull, jobId)
}

// DispatchFunction resolves a fan-out function to a task and dispatches it to
// one agent under a job id.
func (cp *Controlplane) DispatchFunction(ctx context.Context, agentId, jobId, function string, args map[string]interface{}) error {

	taskType, payload, err := resolveFunction(function, args)
	if err != nil {
		return err
	}

	_, err = cp.dispatchTask(ctx, agentId, jobId, taskType, payload)
	return err
}

// ObserveReactorFire records one reactor action's outcome for /metrics.
func (cp *Controlplane) ObserveReactorFire(outcome string) {
	cp.metrics.observeReactorFire(outcome)
}
