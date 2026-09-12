package queries

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// An orchestration is an ordered, multi-agent workflow and a run is one execution
// of it. The run rows are the record of what a coordinated rollout actually did,
// and they are also one of the four tables retention prunes - so they are history
// in both senses: the thing an operator reads afterwards, and the thing that
// grows unbounded if nobody sweeps it.

func rollingStep(name string) types.Step {
	return types.Step{
		Name:     name,
		Selector: webSelector(),
		Function: "converge",
		Args:     map[string]interface{}{"test": false},
		Batch:    "25%",
		Require:  []string{"database"},
	}
}

func TestOrchestrationRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orchestration_test")

	id, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{
		OrganisationId: mine,
		Name:           "rollout",
		Steps:          []types.Step{rollingStep("database"), rollingStep("web")},
	})
	if err != nil {
		t.Fatal(err)
	}

	orchestration, err := GetOrchestration(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if orchestration.Name != "rollout" {
		t.Errorf("name = %q, want rollout", orchestration.Name)
	}
	if len(orchestration.Steps) != 2 {
		t.Fatalf("steps = %+v, want both", orchestration.Steps)
	}
	if orchestration.Steps[0].Name != "database" || orchestration.Steps[1].Name != "web" {
		t.Errorf("the steps came back out of order: %+v", orchestration.Steps)
	}
	if orchestration.Steps[0].Batch != "25%" || len(orchestration.Steps[0].Require) != 1 {
		t.Errorf("a step lost its batch or its dependency: %+v", orchestration.Steps[0])
	}
	if len(orchestration.Steps[0].Selector.Requirements) != 2 {
		t.Errorf("a step lost its selector: %+v", orchestration.Steps[0].Selector)
	}
}

// An orchestration with no steps is a legitimate draft, and the column is NOT
// NULL with a `[]` default. A nil slice has to be written as an empty array or
// the scan cannot read it back.
func TestOrchestrationWithNoStepsRoundTrips(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orchestration_zero_test")

	id, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: "draft"})
	if err != nil {
		t.Fatal(err)
	}

	orchestration, err := GetOrchestration(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if orchestration.Steps == nil {
		t.Error("steps came back nil: the console renders a list here")
	}
	if len(orchestration.Steps) != 0 {
		t.Errorf("an empty orchestration came back with steps: %+v", orchestration.Steps)
	}
}

func TestOrchestrationIsScopedToItsOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_orchestration_scope_test")

	id, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := GetOrchestration(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation read an orchestration")
	}
	if err := UpdateOrchestration(t.Context(), db, id, theirs, "hijacked", nil); err == nil {
		t.Error("another organisation updated an orchestration")
	}
	if err := DeleteOrchestration(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation deleted an orchestration")
	}

	orchestration, err := GetOrchestration(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if orchestration.Name != "rollout" {
		t.Errorf("the orchestration was renamed anyway: %q", orchestration.Name)
	}

	if _, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: theirs, Name: "theirs"}); err != nil {
		t.Fatal(err)
	}
	listed, err := ListOrchestrations(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].Name != "rollout" {
		t.Errorf("listed %+v, want only this organisation's", listed)
	}
}

func TestOrchestrationReportsNotFound(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orchestration_missing_test")

	id, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteOrchestration(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}

	if _, err := GetOrchestration(t.Context(), db, id, mine); err == nil {
		t.Error("a deleted orchestration still reads")
	}
	if err := UpdateOrchestration(t.Context(), db, id, mine, "x", nil); err == nil {
		t.Error("updating a deleted orchestration reported success")
	}
	if err := DeleteOrchestration(t.Context(), db, id, mine); err == nil {
		t.Error("deleting an orchestration twice reported success the second time")
	}
}

func TestListOrchestrationsOrdersByNameAndNeverReturnsNil(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orchestration_list_test")

	listed, err := ListOrchestrations(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if listed == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}

	for _, name := range []string{"zulu", "alpha", "mike"} {
		if _, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: name}); err != nil {
			t.Fatal(err)
		}
	}

	if listed, err = ListOrchestrations(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(listed) != 3 {
		t.Fatalf("listed %d orchestrations, want 3", len(listed))
	}
	if listed[0].Name != "alpha" || listed[2].Name != "zulu" {
		t.Errorf("order = %s, %s, %s; want them by name", listed[0].Name, listed[1].Name, listed[2].Name)
	}
}

// A run is written when the rollout starts and updated as each step reports, so
// the row is read by a console watching a rollout in progress. The step results
// have to survive every update, because they are the only record of which wave
// got as far as which host.
func TestOrchestrationRunProgressesAndIsScoped(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_orchestration_run_test")

	orchestrationId, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}

	runId, err := CreateOrchestrationRun(t.Context(), db, types.OrchestrationRun{
		OrganisationId:  mine,
		OrchestrationId: orchestrationId,
		Name:            "rollout",
		Status:          types.OrchestrationRunRunning,
		Steps:           []types.StepResult{{Name: "database", Status: "running", Total: 4}},
	})
	if err != nil {
		t.Fatal(err)
	}

	run, err := GetOrchestrationRun(t.Context(), db, runId, mine)
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != types.OrchestrationRunRunning || run.OrchestrationId != orchestrationId {
		t.Errorf("run = %+v, want the one that was created", run)
	}
	if len(run.Steps) != 1 || run.Steps[0].Total != 4 {
		t.Errorf("steps = %+v, want the first wave as it was recorded", run.Steps)
	}

	err = UpdateOrchestrationRun(t.Context(), db, runId, types.OrchestrationRunSucceeded, []types.StepResult{
		{Name: "database", JobId: "j-1", Status: "succeeded", Returned: 4, Total: 4},
		{Name: "web", JobId: "j-2", Status: "succeeded", Returned: 8, Total: 8},
	})
	if err != nil {
		t.Fatal(err)
	}

	if run, err = GetOrchestrationRun(t.Context(), db, runId, mine); err != nil {
		t.Fatal(err)
	}
	if run.Status != types.OrchestrationRunSucceeded {
		t.Errorf("status = %q, want succeeded", run.Status)
	}
	if len(run.Steps) != 2 || run.Steps[1].JobId != "j-2" || run.Steps[1].Returned != 8 {
		t.Errorf("the final step results did not land: %+v", run.Steps)
	}

	if _, err := GetOrchestrationRun(t.Context(), db, runId, theirs); err == nil {
		t.Error("another organisation read a run")
	}
}

// Newest first: an operator opening the runs page is looking for the rollout
// that just happened, not the first one ever recorded.
func TestListOrchestrationRunsOrdersNewestFirst(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_orchestration_run_order_test")

	orchestrationId, err := CreateOrchestration(t.Context(), db, CreateOrchestrationParams{OrganisationId: mine, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}

	runs, err := ListOrchestrationRuns(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if runs == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}
	if len(runs) != 0 {
		t.Fatalf("a fresh organisation has %d runs", len(runs))
	}

	for _, name := range []string{"first", "second", "third"} {
		if _, err := CreateOrchestrationRun(t.Context(), db, types.OrchestrationRun{
			OrganisationId: mine, OrchestrationId: orchestrationId, Name: name, Status: types.OrchestrationRunSucceeded,
		}); err != nil {
			t.Fatal(err)
		}
		// CURRENT_TIMESTAMP is per-statement, so without a gap the three rows can
		// share a created_at and the order becomes undefined.
		time.Sleep(2 * time.Millisecond)
	}
	if _, err := CreateOrchestrationRun(t.Context(), db, types.OrchestrationRun{
		OrganisationId: theirs, OrchestrationId: orchestrationId, Name: "theirs", Status: types.OrchestrationRunSucceeded,
	}); err != nil {
		t.Fatal(err)
	}

	if runs, err = ListOrchestrationRuns(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(runs) != 3 {
		t.Fatalf("listed %d runs, want this organisation's three", len(runs))
	}
	if runs[0].Name != "third" || runs[2].Name != "first" {
		t.Errorf("order = %s, %s, %s; want newest first", runs[0].Name, runs[1].Name, runs[2].Name)
	}
}
