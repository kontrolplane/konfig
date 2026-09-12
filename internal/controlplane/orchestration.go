package controlplane

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// orchestrationStepTimeout bounds how long a step waits for its job to return
// before moving on. The task-timeout sweep fails a truly stuck task, so a step
// always eventually resolves.
const orchestrationStepTimeout = taskTimeout + time.Minute

// runOrchestration starts a run of the named orchestration and returns the run
// record immediately; the steps execute in the background.
// It is a manager's to trigger, like the other write paths, since it fans
// arbitrary functions across tiers of the fleet. requireManager records only
// refusals, so until now a run that went ahead left no entry: the fan-out is
// attributable per step, but the decision to start it was not. It is recorded
// by name and run id, which is what ties it to the per-step jobs afterwards.
func (cp *Controlplane) runOrchestration(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	id, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid orchestration id", http.StatusBadRequest)
		return
	}

	if !cp.auditor().RequireManager(w, r, types.AuditOrchestrateRun, id.String()) {
		return
	}

	orchestration, err := queries.GetOrchestration(r.Context(), cp.authDB, id, organisationId)
	if err != nil {
		http.Error(w, "orchestration not found", http.StatusNotFound)
		return
	}

	run, err := cp.startOrchestrationRun(r.Context(), organisationId, orchestration)
	if err != nil {
		cp.auditor().Request(r, types.AuditOrchestrateRun, orchestration.Name, types.AuditFailure,
			map[string]interface{}{"error": err.Error()})
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}

	cp.auditor().Request(r, types.AuditOrchestrateRun, orchestration.Name, types.AuditSuccess,
		map[string]interface{}{"run_id": run.Id.String(), "steps": len(orchestration.Steps)})

	handlers.JSON(w, http.StatusAccepted, run)
}

// startOrchestrationRun records a new run (every step pending, so the record is
// complete from the first read) and kicks off its execution in the background.
// Both the run endpoint and the scheduler use it.
func (cp *Controlplane) startOrchestrationRun(ctx context.Context, organisationId uuid.UUID, orchestration types.Orchestration) (types.OrchestrationRun, error) {

	steps := make([]types.StepResult, len(orchestration.Steps))
	for i, step := range orchestration.Steps {
		steps[i] = types.StepResult{Name: step.Name, Status: types.StepStatusPending}
	}

	run := types.OrchestrationRun{
		OrganisationId:  organisationId,
		OrchestrationId: orchestration.Id,
		Name:            orchestration.Name,
		Status:          types.OrchestrationRunRunning,
		Steps:           steps,
	}
	runId, err := queries.CreateOrchestrationRun(ctx, cp.authDB, run)
	if err != nil {
		return types.OrchestrationRun{}, err
	}
	run.Id = runId

	// Run under the controlplane's context. The run is recorded before the
	// handler answers and is stepped through long afterwards, so binding it to
	// the request would have the caller's disconnect abandon a run that only
	// executeOrchestration ever writes a terminal status for.
	panics.Go("orchestration run "+runId.String(), func() { cp.executeOrchestration(cp.ctx, runId, organisationId, orchestration) })

	return run, nil
}

// executeOrchestration runs an orchestration's steps in requisite order. Each
// step fans out as a job (the same path as `/run`) and the engine waits for it
// to return before evaluating the next. A step is skipped when a step it
// requires did not succeed; a failed step stops the run unless it is marked
// continue_on_failure.
// Results are kept in declared order for stable display, with a name index for
// gating, and completion goes through one path that persists the final status
// and publishes the completion event together, so the two never disagree about
// how a run ended. The started event is published before anything is ordered or
// dispatched, so a consumer tracking runs in flight always sees the start of
// the run it later sees complete, including one that dies on its own requisite
// cycle. Each step outcome is its own event: a long rolling restart is
// otherwise a single silence between started and completed, and the step that
// failed is what an operator, or a reactor rolling something back, reacts to.
// Failure is fail-fast, so everything not yet run is skipped.
func (cp *Controlplane) executeOrchestration(ctx context.Context, runId, organisationId uuid.UUID, orchestration types.Orchestration) {

	results := make([]types.StepResult, len(orchestration.Steps))
	byName := map[string]*types.StepResult{}
	for i, step := range orchestration.Steps {
		results[i] = types.StepResult{Name: step.Name, Status: types.StepStatusPending}
		byName[step.Name] = &results[i]
	}

	persist := func(status types.OrchestrationRunStatus) {
		if err := queries.UpdateOrchestrationRun(ctx, cp.authDB, runId, status, results); err != nil {
			slog.Error("persisting orchestration run failed", slog.Any("run_id", runId), slog.Any("error", err))
		}
	}

	complete := func(status types.OrchestrationRunStatus, runErr error) {
		persist(status)
		cp.emitEvent("orchestration", "completed", "", organisationId, completedEventData(runId, orchestration, results, status, runErr))
	}

	started := orchestrationEventData(runId, orchestration)
	started["steps"] = len(orchestration.Steps)
	cp.emitEvent("orchestration", "started", "", organisationId, started)

	ordered, err := orderSteps(orchestration.Steps)
	if err != nil {
		slog.Error("orchestration failed", slog.String("orchestration", orchestration.Name), slog.Any("error", err))
		complete(types.OrchestrationRunFailed, err)
		return
	}

	slog.Info("orchestration run starting", slog.String("orchestration", orchestration.Name), slog.Any("run_id", runId), slog.Int("steps", len(ordered)))

	runFailed := false
	for _, step := range ordered {
		result := byName[step.Name]

		if blocked := firstUnsatisfied(step.Require, byName); blocked != "" {
			result.Status = types.StepStatusSkipped
			slog.Info("orchestration step skipped", slog.Any("run_id", runId), slog.String("step", step.Name), slog.String("unsatisfied_requisite", blocked))
			persist(types.OrchestrationRunRunning)
			skipped := stepEventData(runId, orchestration, step, *result)
			skipped["unsatisfied_requisite"] = blocked
			cp.emitEvent("orchestration", "step", "", organisationId, skipped)
			continue
		}

		result.Status = types.StepStatusRunning
		persist(types.OrchestrationRunRunning)

		ok, jobId, returned, total := cp.executeStep(ctx, organisationId, orchestration.Name, step)
		result.JobId = jobId
		result.Returned = returned
		result.Total = total
		if ok {
			result.Status = types.StepStatusSucceeded
		} else {
			result.Status = types.StepStatusFailed
			runFailed = true
		}
		slog.Info("orchestration step finished", slog.Any("run_id", runId), slog.String("step", step.Name), slog.Any("status", result.Status), slog.Int("returned", returned), slog.Int("total", total))
		persist(types.OrchestrationRunRunning)
		cp.emitEvent("orchestration", "step", "", organisationId, stepEventData(runId, orchestration, step, *result))

		if !ok && !step.ContinueOnFailure {
			for i := range results {
				if results[i].Status == types.StepStatusPending {
					results[i].Status = types.StepStatusSkipped
				}
			}
			complete(types.OrchestrationRunFailed, nil)
			return
		}
	}

	if runFailed {
		complete(types.OrchestrationRunFailed, nil)
	} else {
		complete(types.OrchestrationRunSucceeded, nil)
	}
}

// orchestrationEventData is the identity every orchestration event carries: the
// name an operator reads, and the run id that ties started/step/completed
// together and points at the run's stored record.
func orchestrationEventData(runId uuid.UUID, orchestration types.Orchestration) map[string]interface{} {
	return map[string]interface{}{
		"orchestration":    orchestration.Name,
		"orchestration_id": orchestration.Id.String(),
		"run_id":           runId.String(),
	}
}

// stepEventData describes one step's outcome. The function is named but its args
// are not: a step's args are a command line or a file's content, which has no
// business on a broadcast stream (see scheduleEventData). job_id is the handle to
// the per-agent results, so the detail stays where it is durable.
func stepEventData(runId uuid.UUID, orchestration types.Orchestration, step types.Step, result types.StepResult) map[string]interface{} {

	data := orchestrationEventData(runId, orchestration)
	data["step"] = step.Name
	data["function"] = step.Function
	data["status"] = string(result.Status)
	data["returned"] = result.Returned
	data["total"] = result.Total
	if result.JobId != "" {
		data["job_id"] = result.JobId
	}
	return data
}

// completedEventData summarises a finished run: the outcome, the tally per step
// status, and the first step that failed - which is the one line a webhook wants
// to say ("deploy_web failed at restart_web"). runErr is set only when the run
// never got as far as its steps (a requisite cycle).
func completedEventData(runId uuid.UUID, orchestration types.Orchestration, results []types.StepResult, status types.OrchestrationRunStatus, runErr error) map[string]interface{} {

	data := orchestrationEventData(runId, orchestration)
	data["status"] = string(status)
	data["steps"] = len(results)

	outcomes := stepOutcomes(results)
	data["succeeded"] = outcomes[types.StepStatusSucceeded]
	data["failed"] = outcomes[types.StepStatusFailed]
	data["skipped"] = outcomes[types.StepStatusSkipped]

	if failed := firstFailedStep(results); failed != "" {
		data["failed_step"] = failed
	}
	if runErr != nil {
		data["error"] = runErr.Error()
	}
	return data
}

// stepOutcomes tallies a run's step results by status.
func stepOutcomes(results []types.StepResult) map[types.StepStatus]int {
	outcomes := map[types.StepStatus]int{}
	for _, result := range results {
		outcomes[result.Status]++
	}
	return outcomes
}

// firstFailedStep names the step that failed first (in declared order), or "" when
// none did.
func firstFailedStep(results []types.StepResult) string {
	for _, result := range results {
		if result.Status == types.StepStatusFailed {
			return result.Name
		}
	}
	return ""
}

// executeStep dispatches one step as a job, waits for it to return, and reports
// whether every target succeeded, along with the returned/total counts.
// The health gate runs when the step declares one, holding the rollout after
// each wave until the hosts it just touched are back; nil is what every step
// did before this existed. An unbatched step is one wave, so its gate runs once
// after it - a step that reboots a whole tier at once is a choice the author
// made, but the gate still has to hold the run until the tier is back or the
// next step is dispatched at a fleet that is not there. For a batched step,
// runBatched blocks per wave, which is the pacing a step wants and where the
// gate belongs: between one wave coming back and the next going out.
//
// A step succeeds only when every target returned and none failed, so an
// offline target, pre-recorded as failed, fails the step. A gate that did not
// pass fails it whatever the tasks said, and that is the point: every task in a
// reboot wave "succeeded", the hosts having acknowledged the reboot and gone
// down. The verdict has to be about the service rather than the dispatch, or
// the run marches on over a tier that never came back.
func (cp *Controlplane) executeStep(ctx context.Context, organisationId uuid.UUID, orchestration string, step types.Step) (bool, string, int, int) {

	job, online, dispatch, batchSize, err := cp.prepareJob(ctx, organisationId, step.Selector, nil, step.Function, step.Args, step.Batch, "orchestration "+orchestration+" step "+step.Name)
	if err != nil {
		slog.Error("orchestration step failed", slog.String("step", step.Name), slog.Any("error", err))
		return false, "", 0, 0
	}

	var passes gate
	if wait, gated := step.Gate(); gated {
		passes = func(wave []*types.Agent, since time.Time) error {
			return cp.awaitWaveHealthy(ctx, job.Id, wave, wait, since)
		}
	}

	gateFailed := error(nil)

	if batchSize == 0 {
		ids := make([]string, 0, len(online))
		for _, agent := range online {
			id, dispatchErr := dispatch(agent)
			if dispatchErr != nil {
				slog.Error("orchestration step dispatch failed", slog.String("step", step.Name), slog.String("agent_id", agent.Id), slog.Any("error", dispatchErr))
				continue
			}
			ids = append(ids, id)
		}
		cp.waitForTasks(ctx, ids, orchestrationStepTimeout)

		if passes != nil {
			gateFailed = passes(online, time.Now())
		}
	} else {
		gateFailed = cp.runBatched(ctx, job.Id, online, batchSize, dispatch, passes)
	}

	report, err := cp.buildJobReport(ctx, job)
	if err != nil {
		return false, job.Id, 0, 0
	}

	succeeded := report.Complete
	for _, agent := range report.Agents {
		if agent.Status == types.TaskStatusFailed {
			succeeded = false
		}
	}

	if gateFailed != nil {
		slog.Error("orchestration step failed its health gate",
			slog.String("step", step.Name), slog.Any("error", gateFailed))
		succeeded = false
	}

	return succeeded, job.Id, report.Returned, report.Total
}

// orderSteps returns the steps in an order that respects every `require` (a
// required step comes first). It errors on a requisite cycle. An unknown
// requisite is left for the run-time gate to skip, not ordered around.
// The walk is in declaration order, so independent steps keep a stable one.
func orderSteps(steps []types.Step) ([]types.Step, error) {

	remaining := map[string]bool{}
	for _, step := range steps {
		remaining[step.Name] = true
	}

	ordered := []types.Step{}
	for len(remaining) > 0 {
		progressed := false

		for _, step := range steps {
			if !remaining[step.Name] {
				continue
			}
			ready := true
			for _, requisite := range step.Require {
				if remaining[requisite] {
					ready = false
					break
				}
			}
			if !ready {
				continue
			}
			ordered = append(ordered, step)
			delete(remaining, step.Name)
			progressed = true
		}

		if !progressed {
			return nil, fmt.Errorf("requisite cycle among steps")
		}
	}

	return ordered, nil
}

// firstUnsatisfied returns the first requisite that has not succeeded (including
// an unknown one), or "" when all requisites succeeded.
func firstUnsatisfied(require []string, byName map[string]*types.StepResult) string {
	for _, requisite := range require {
		result, ok := byName[requisite]
		if !ok || result.Status != types.StepStatusSucceeded {
			return requisite
		}
	}
	return ""
}

// listOrchestrationRuns lists the caller's organisation orchestration runs.
func (cp *Controlplane) listOrchestrationRuns(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	runs, err := queries.ListOrchestrationRuns(r.Context(), cp.authDB, organisationId)
	if err != nil {
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, runs)
}

// getOrchestrationRun returns one orchestration run.
func (cp *Controlplane) getOrchestrationRun(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	id, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid run id", http.StatusBadRequest)
		return
	}

	run, err := queries.GetOrchestrationRun(r.Context(), cp.authDB, id, organisationId)
	if err != nil {
		http.Error(w, "orchestration run not found", http.StatusNotFound)
		return
	}

	handlers.JSON(w, http.StatusOK, run)
}
