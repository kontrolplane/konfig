package controlplane

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// TestOrderSteps checks requisites beat declaration order: restart-web requires
// migrate-db, so migrate-db runs first even though it is declared second.
func TestOrderSteps(t *testing.T) {

	steps := []types.Step{
		{Name: "restart-web", Require: []string{"migrate-db"}},
		{Name: "migrate-db"},
	}

	ordered, err := orderSteps(steps)
	if err != nil {
		t.Fatalf("orderSteps: %v", err)
	}
	if len(ordered) != 2 || ordered[0].Name != "migrate-db" || ordered[1].Name != "restart-web" {
		t.Errorf("order = [%s, %s], want [migrate-db, restart-web]", ordered[0].Name, ordered[1].Name)
	}
}

func TestOrderStepsCycle(t *testing.T) {

	cyclic := []types.Step{
		{Name: "a", Require: []string{"b"}},
		{Name: "b", Require: []string{"a"}},
	}

	if _, err := orderSteps(cyclic); err == nil {
		t.Error("orderSteps accepted a requisite cycle, want an error")
	}
}

func TestFirstUnsatisfied(t *testing.T) {

	byName := map[string]*types.StepResult{
		"a": {Status: types.StepStatusSucceeded},
		"b": {Status: types.StepStatusFailed},
	}

	if got := firstUnsatisfied([]string{"a"}, byName); got != "" {
		t.Errorf("a succeeded, want satisfied, got %q", got)
	}
	if got := firstUnsatisfied([]string{"a", "b"}, byName); got != "b" {
		t.Errorf("b failed, want b unsatisfied, got %q", got)
	}
	if got := firstUnsatisfied([]string{"missing"}, byName); got != "missing" {
		t.Errorf("unknown requisite must be unsatisfied, got %q", got)
	}
}

// Every orchestration event carries the run id, because that is what ties a
// started/step/completed sequence together and back to the stored run.
func TestOrchestrationEventData(t *testing.T) {

	runId := uuid.New()
	orchestration := types.Orchestration{Id: uuid.New(), Name: "deploy_web"}

	data := orchestrationEventData(runId, orchestration)

	if data["orchestration"] != "deploy_web" || data["run_id"] != runId.String() || data["orchestration_id"] != orchestration.Id.String() {
		t.Errorf("data = %+v, want the orchestration, its id and the run id", data)
	}
}

// The step event names the function but never its args (a command line), and
// carries the job id an operator follows to the per-agent results.
//
// A step that never got a job (an unresolvable selector or function) omits
// the key rather than publishing an empty handle.
func TestStepEventData(t *testing.T) {

	runId := uuid.New()
	orchestration := types.Orchestration{Id: uuid.New(), Name: "deploy_web"}
	step := types.Step{
		Name:     "restart-web",
		Function: "command",
		Args:     map[string]interface{}{"command": "systemctl restart nginx --token=s3cret"},
	}
	result := types.StepResult{Name: "restart-web", JobId: "job-1", Status: types.StepStatusFailed, Returned: 3, Total: 4}

	data := stepEventData(runId, orchestration, step, result)

	if data["step"] != "restart-web" || data["status"] != string(types.StepStatusFailed) {
		t.Errorf("data = %+v, want the step name and its outcome", data)
	}
	if data["function"] != "command" || data["job_id"] != "job-1" || data["returned"] != 3 || data["total"] != 4 {
		t.Errorf("data = %+v, want the function, job and returned/total", data)
	}
	if rendered := fmt.Sprint(data); strings.Contains(rendered, "s3cret") || strings.Contains(rendered, "systemctl") {
		t.Errorf("the step args must stay out of the payload: %s", rendered)
	}

	noJob := stepEventData(runId, orchestration, step, types.StepResult{Name: "restart-web", Status: types.StepStatusFailed})
	if _, ok := noJob["job_id"]; ok {
		t.Errorf("data = %+v, want no job_id when no job was created", noJob)
	}
}

// The completion payload is what a webhook turns into one line, so it has to say
// how the run ended and which step took it down.
func TestCompletedEventData(t *testing.T) {

	runId := uuid.New()
	orchestration := types.Orchestration{Id: uuid.New(), Name: "deploy_web"}
	results := []types.StepResult{
		{Name: "migrate-db", Status: types.StepStatusSucceeded},
		{Name: "restart-web", Status: types.StepStatusFailed},
		{Name: "smoke-test", Status: types.StepStatusSkipped},
	}

	data := completedEventData(runId, orchestration, results, types.OrchestrationRunFailed, nil)

	if data["status"] != string(types.OrchestrationRunFailed) || data["steps"] != 3 {
		t.Errorf("data = %+v, want a failed run of 3 steps", data)
	}
	if data["succeeded"] != 1 || data["failed"] != 1 || data["skipped"] != 1 {
		t.Errorf("data = %+v, want one of each outcome", data)
	}
	if data["failed_step"] != "restart-web" {
		t.Errorf("failed_step = %v, want restart-web", data["failed_step"])
	}
	if _, ok := data["error"]; ok {
		t.Error("a run that executed its steps carries no run-level error")
	}
}

// A run that dies before its steps (a requisite cycle) still completes, and the
// reason is only in the run-level error.
func TestCompletedEventDataRunError(t *testing.T) {

	results := []types.StepResult{{Name: "a", Status: types.StepStatusPending}, {Name: "b", Status: types.StepStatusPending}}

	data := completedEventData(uuid.New(), types.Orchestration{Name: "loop"}, results, types.OrchestrationRunFailed, errors.New("requisite cycle among steps"))

	if data["error"] != "requisite cycle among steps" {
		t.Errorf("data = %+v, want the ordering error", data)
	}
	if data["succeeded"] != 0 || data["failed"] != 0 || data["skipped"] != 0 {
		t.Errorf("data = %+v, want no step outcomes", data)
	}
	if _, ok := data["failed_step"]; ok {
		t.Error("no step ran, so none can be named as the failure")
	}
}

// TestStepOutcomesAndFirstFailed checks the per-step outcomes and which failure
// is reported first. Results are in declared order, so the first failure named
// is the one the run hit first.
func TestStepOutcomesAndFirstFailed(t *testing.T) {

	results := []types.StepResult{
		{Name: "a", Status: types.StepStatusSucceeded},
		{Name: "b", Status: types.StepStatusFailed},
		{Name: "c", Status: types.StepStatusFailed},
	}

	outcomes := stepOutcomes(results)
	if outcomes[types.StepStatusSucceeded] != 1 || outcomes[types.StepStatusFailed] != 2 {
		t.Errorf("outcomes = %+v, want 1 succeeded and 2 failed", outcomes)
	}
	if got := firstFailedStep(results); got != "b" {
		t.Errorf("firstFailedStep = %q, want b", got)
	}
	if got := firstFailedStep(results[:1]); got != "" {
		t.Errorf("firstFailedStep with no failure = %q, want empty", got)
	}
}
