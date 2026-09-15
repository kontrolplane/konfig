package controlplane

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/controlplane/render"
)

// Planning a ref that is already live reports nothing. The render being shared
// with the converge is structural (both go through profileStates), but the
// comparison is not: it marshals each resource, and anything unstable in that -
// a slice whose order varies between renders, a field that serialises
// differently each time - would show phantom changes on every agent and make
// the gate useless.
//
// Dispatch exactly what the manifest renders, which is what a converge of
// this ref would have sent.
func TestPlanningTheLiveRefIsEmpty(t *testing.T) {

	agent := &types.Agent{Id: "web-01", Facts: map[string]string{"role": "web", "hostname": "web-01"}}
	manifest := planManifest()

	cp := &Controlplane{dispatched: newDispatchTracker()}

	live := render.Merge(render.ProfileStates(agent, manifest.Profiles, cp.planVars(t.Context(), agent, manifest.Values), moduleLookup(manifest)))
	cp.dispatched.states[agent.Id] = live

	planned := cp.planForAgent(t.Context(), agent, manifest)

	if planned.Error != "" {
		t.Fatalf("unexpected error: %s", planned.Error)
	}
	if len(planned.Changes) != 0 {
		t.Errorf("planning the live ref reported %d change(s): %v", len(planned.Changes), planned.Changes)
	}
	if planned.Unchanged == 0 {
		t.Error("nothing was compared, so the empty result proves nothing")
	}
}

// A change in the ref is reported as the kind of change it is, not merely as
// "different": a reviewer decides differently about a removed service than a
// changed file body.
//
// The baseline: the same state, minus the package (so the ref adds it),
// with a different file body (so the ref changes it), plus a service the
// ref no longer declares (so the ref removes it). And a resource that did
// not move is not reported at all, which is what keeps a plan of a large
// fleet readable.
func TestPlanReportsAddedChangedAndRemoved(t *testing.T) {

	agent := &types.Agent{Id: "web-01", Facts: map[string]string{"role": "web", "hostname": "web-01"}}
	manifest := planManifest()

	cp := &Controlplane{dispatched: newDispatchTracker()}

	baseline := render.Merge(render.ProfileStates(agent, manifest.Profiles, cp.planVars(t.Context(), agent, manifest.Values), moduleLookup(manifest)))
	baseline.Packages = nil
	if len(baseline.Files) == 0 {
		t.Fatal("fixture rendered no files")
	}
	baseline.Files[0].Content = "something else entirely"
	baseline.Services = append(baseline.Services, types.Service{Name: "retired", Ensure: "running"})

	cp.dispatched.states[agent.Id] = baseline

	actions := map[string]string{}
	for _, change := range cp.planForAgent(t.Context(), agent, manifest).Changes {
		actions[change.Id] = change.Action
	}

	for id, want := range map[string]string{
		"package.nginx":   "added",
		"file.nginx_conf": "changed",
		"service.retired": "removed",
	} {
		if got := actions[id]; got != want {
			t.Errorf("%s: action %q, want %q (all: %v)", id, got, want, actions)
		}
	}

	if _, reported := actions["service.nginx"]; reported {
		t.Errorf("an unchanged resource was reported as a change: %v", actions)
	}
}

// A host that has never converged has no baseline, and saying "everything is
// added" would be both true and useless: it would fire the gate on enrolment
// rather than on a config change.
func TestNeverConvergedAgentReportsNoBaselineRatherThanEverything(t *testing.T) {

	agent := &types.Agent{Id: "fresh-01", Facts: map[string]string{"role": "web"}}
	cp := &Controlplane{dispatched: newDispatchTracker()}

	planned := cp.planForAgent(t.Context(), agent, planManifest())

	if planned.Error == "" {
		t.Fatal("a never-converged agent produced a diff against nothing")
	}
	if len(planned.Changes) != 0 {
		t.Errorf("no baseline, but %d change(s) were reported", len(planned.Changes))
	}
	if !strings.Contains(planned.Error, "baseline") {
		t.Errorf("the reason is not stated: %q", planned.Error)
	}
}

// The trap this feature would otherwise ship with: the baseline is the state the
// agent was actually sent, rendered with secrets open, so a plan that rendered
// them sealed would report a phantom "changed" on every file interpolating a
// secret, on every agent, forever - and a gate that always fires is a gate
// nobody keeps.
//
// So both sides render the same way, and the report stays safe by carrying only
// the resource id (asserted below), not by refusing to resolve.
//
// An env:// reference resolves on the dispatch path, so the agent holds the
// plaintext. A plan of the same ref must reach the same bytes.
func TestASecretDoesNotProduceAPhantomChange(t *testing.T) {

	agent := &types.Agent{Id: "web-01", Facts: map[string]string{"role": "web"}}
	manifest := config.Manifest{
		Values: []types.Value{{Name: "app", Data: map[string]string{"password": "env://PLAN_TEST_SECRET"}}},
		Profiles: []types.Profile{{
			Name:     "app",
			Selector: types.Selector{},
			Document: "file \"app_config\" {\n  path    = \"/etc/app.conf\"\n  content = \"password=${value.password}\"\n}\n",
		}},
	}

	t.Setenv("SECRETS_ENV_ALLOW", "PLAN_TEST_SECRET")
	t.Setenv("PLAN_TEST_SECRET", "hunter2")

	cp := &Controlplane{dispatched: newDispatchTracker()}
	dispatched := render.Merge(render.ProfileStates(agent, manifest.Profiles, cp.planVars(t.Context(), agent, manifest.Values), moduleLookup(manifest)))
	if len(dispatched.Files) == 0 || !strings.Contains(dispatched.Files[0].Content, "hunter2") {
		t.Fatalf("the fixture did not resolve the secret, so it proves nothing: %+v", dispatched.Files)
	}
	cp.dispatched.states[agent.Id] = dispatched

	planned := cp.planForAgent(t.Context(), agent, manifest)
	if len(planned.Changes) != 0 {
		t.Errorf("an unchanged secret was reported as a change: %v", planned.Changes)
	}
}

// And the report itself carries no content, which is what makes a plan safe to
// paste into a pull request even though it renders secrets to compare them.
//
// A baseline holding the *old* secret, so the plan genuinely reports a
// change to a line containing one.
func TestThePlanReportCarriesNoContent(t *testing.T) {

	agent := &types.Agent{Id: "web-01", Facts: map[string]string{"role": "web"}}
	manifest := config.Manifest{
		Values: []types.Value{{Name: "app", Data: map[string]string{"password": "env://PLAN_TEST_SECRET"}}},
		Profiles: []types.Profile{{
			Name:     "app",
			Selector: types.Selector{},
			Document: "file \"app_config\" {\n  path    = \"/etc/app.conf\"\n  content = \"password=${value.password}\"\n}\n",
		}},
	}
	t.Setenv("SECRETS_ENV_ALLOW", "PLAN_TEST_SECRET")
	t.Setenv("PLAN_TEST_SECRET", "hunter2")

	cp := &Controlplane{dispatched: newDispatchTracker()}
	cp.dispatched.states[agent.Id] = types.DesiredState{
		Files: []types.File{{Name: "app_config", Path: "/etc/app.conf", Content: "password=correcthorse"}},
	}

	planned := cp.planForAgent(t.Context(), agent, manifest)
	if len(planned.Changes) != 1 || planned.Changes[0].Action != "changed" {
		t.Fatalf("the changed secret was not reported: %v", planned.Changes)
	}

	encoded, err := json.Marshal(planned)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"hunter2", "correcthorse", "password="} {
		if strings.Contains(string(encoded), leak) {
			t.Errorf("the report carries content (%q): %s", leak, encoded)
		}
	}
}

// Values merge by priority, the same rule a converge applies, or a plan of a
// ref whose values overlap would report a change that a converge would not make.
func TestPlanValuesMergeByPriority(t *testing.T) {

	agent := &types.Agent{Id: "web-01", Facts: map[string]string{"role": "web"}}

	// In the order ParseManifest and the database's ORDER BY both produce:
	// lowest priority first, so the last write wins. planVars consumes that
	// order rather than establishing it, which is why the ordering is asserted
	// where it is produced - see TestAManifestOrdersProfilesAndValuesLikeTheDatabase.
	values := []types.Value{
		{Name: "low", Priority: 1, Data: map[string]string{"env": "default", "region": "eu"}},
		{Name: "high", Priority: 10, Data: map[string]string{"env": "production"}},
	}

	data := (&Controlplane{}).planVars(t.Context(), agent, values)["value"].(map[string]string)
	if data["env"] != "production" {
		t.Errorf("priority was not applied: env = %q, want production", data["env"])
	}
	if data["region"] != "eu" {
		t.Errorf("a lower-priority key was lost: region = %q", data["region"])
	}
}

// A value whose selector does not match the agent is not in its context, which
// is what makes a plan per-agent rather than fleet-wide.
func TestPlanValuesRespectSelectors(t *testing.T) {

	agent := &types.Agent{Id: "db-01", Facts: map[string]string{"role": "database"}}
	values := []types.Value{{
		Name: "web-only",
		Selector: types.Selector{Requirements: []types.Requirement{
			{Fact: "role", Operator: types.OperatorEquals, Value: "web"},
		}},
		Data: map[string]string{"port": "80"},
	}}

	if data := (&Controlplane{}).planVars(t.Context(), agent, values)["value"].(map[string]string); data["port"] != "" {
		t.Errorf("a value for another role leaked into this agent's plan: %v", data)
	}
}

// diffStates compares content, not just presence, and any field counts: a new
// resource kind or a new field on an existing one is covered without this
// needing to be taught about it.
func TestDiffComparesEveryField(t *testing.T) {

	before := types.DesiredState{Packages: []types.Package{{Name: "nginx", Ensure: "present", Version: "1.24.0"}}}
	after := types.DesiredState{Packages: []types.Package{{Name: "nginx", Ensure: "present", Version: "1.25.0"}}}

	changes, unchanged := diffStates(before, after)

	if len(changes) != 1 || changes[0].Action != "changed" {
		t.Fatalf("a version bump was not reported as a change: %v", changes)
	}
	if unchanged != 0 {
		t.Errorf("unchanged = %d, want 0", unchanged)
	}
}

// Every resource kind a state can carry is compared.
//
// This is the failure mode worth a test: add a sixteenth resource kind, forget
// the line in resourceBodies, and the plan does not report an error - it
// reports "no changes" for a ref that changes that kind, which is worse than
// erroring because a gate would pass on it. Reflection over DesiredState means
// the new field fails this the day it is added rather than the day someone
// notices a plan was wrong.
//
// A non-slice field is state metadata rather than a resource list. One
// resource of this kind, named distinctly so it can be found in the output
// whatever id scheme its kind uses.
func TestEveryResourceKindIsPlanned(t *testing.T) {

	state := reflect.ValueOf(&types.DesiredState{}).Elem()

	for i := 0; i < state.NumField(); i++ {
		field := state.Type().Field(i)
		if field.Type.Kind() != reflect.Slice {
			continue
		}

		one := reflect.New(field.Type.Elem()).Elem()
		name := one.FieldByName("Name")
		if !name.IsValid() || name.Kind() != reflect.String {
			t.Errorf("%s carries elements with no Name, so a plan cannot identify them", field.Name)
			continue
		}
		name.SetString("planprobe")

		populated := types.DesiredState{}
		reflect.ValueOf(&populated).Elem().Field(i).Set(reflect.Append(reflect.MakeSlice(field.Type, 0, 1), one))

		if len(resourceBodies(populated)) == 0 {
			t.Errorf("DesiredState.%s is not compared by a plan: a ref that changes one would report no changes", field.Name)
		}
	}
}

// planManifest is a small config repo's worth of declarations: one profile with
// three resources of different kinds, and a value the document interpolates.
//
// The document is real HCL rather than a pre-built DesiredState, because the
// render is exactly what these tests are checking: a plan that skipped parsing
// would not be a plan of the ref.
func planManifest() config.Manifest {
	return config.Manifest{
		Values: []types.Value{{
			Name:     "web",
			Priority: 1,
			Data:     map[string]string{"worker_processes": "4"},
		}},
		Profiles: []types.Profile{{
			Name: "web servers",
			Selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "role", Operator: types.OperatorEquals, Value: "web"},
			}},
			Document: `
package "nginx" {
  ensure = "present"
}

service "nginx" {
  ensure  = "running"
  enabled = true
  require = [package.nginx]
}

file "nginx_conf" {
  path    = "/etc/nginx/nginx.conf"
  content = "worker_processes ${value.worker_processes};"
  mode    = "644"
}
`,
		}},
	}
}

// moduleLookup resolves a module out of a manifest, the way planForAgent does.
func moduleLookup(manifest config.Manifest) func(string) (types.Module, error) {
	modules := map[string]types.Module{}
	for _, module := range manifest.Modules {
		modules[module.Name] = module
	}
	return func(name string) (types.Module, error) {
		module, ok := modules[name]
		if !ok {
			return types.Module{}, fmt.Errorf("the ref declares no module %q", name)
		}
		return module, nil
	}
}
