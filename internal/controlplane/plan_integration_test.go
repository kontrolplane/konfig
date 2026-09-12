package controlplane

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/testrepo"
	"github.com/kontrolplane/konfig/pkg/variables"

	"github.com/kontrolplane/konfig/internal/controlplane/render"
)

// The plan endpoint end to end: a real git repository with two commits, cloned
// at a ref the controlplane has never synced, parsed, rendered per agent and
// diffed against what was actually dispatched.
//
// The unit tests cover the diff. What only this can cover is the part that
// touches the world: that a ref which is not the tracked branch is reachable at
// all (a shallow clone of main would not contain it), that the manifest parses
// out of the checkout, and that the route's org scoping holds. Needs git and a
// database, and skips without either.

const planManifestV1 = `
profile "web" {
  document = "profiles/web.hcl"
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}

value "fleet" {
  data = { greeting = "hello" }
}
`

const planDocumentV1 = `
package "nginx" {
  ensure = "present"
}

file "banner" {
  path    = "/etc/banner"
  content = "${value.greeting} from ${hostname}"
}
`

// The second commit: the greeting changes (so the file changes), the package is
// dropped (so it is removed), and a service appears (so it is added). One of
// each verb, from a real commit.
const planManifestV2 = `
profile "web" {
  document = "profiles/web.hcl"
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}

value "fleet" {
  data = { greeting = "goodbye" }
}
`

const planDocumentV2 = `
service "nginx" {
  ensure  = "running"
  enabled = true
}

file "banner" {
  path    = "/etc/banner"
  content = "${value.greeting} from ${hostname}"
}
`

// TestPlanEndpointAgainstARealRepository drives a plan against a real clone.
//
// The baseline is built the ordinary way - sync the source, then dispatch - so
// the comparison a plan makes is against something the real path produced.
// Planning the same commit the fleet is on changes nothing, which is the check
// a CI job runs on every pull request and has to be quiet or it is noise.
// Planning the branch, committed but never synced, is where the controlplane's
// own configuration still describes the first commit. The plan writes nothing:
// the org's configuration still describes main afterwards, so a plan cannot be
// used to sneak an unmerged branch onto the fleet.
func TestPlanEndpointAgainstARealRepository(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('plan-test') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"profiles", "values", "files", "git_sources", "audit_log"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := testrepo.Build(t, map[string]string{
		"konfig.hcl":       planManifestV1,
		"profiles/web.hcl": planDocumentV1,
	})

	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}
	if err := queries.PutGitSource(t.Context(), db, org, source.Repo, source.Branch); err != nil {
		t.Fatal(err)
	}

	if _, _, err := cp.gitsync.Sync(t.Context(), source); err != nil {
		t.Fatalf("the initial sync failed: %v", err)
	}

	agent := &types.Agent{
		Id:             "web-01",
		Name:           "web-01",
		OrganisationId: org,
		Status:         types.AgentStatusOnline,
		Facts:          map[string]string{"role": "web", "hostname": "web-01"},
	}
	if err := cp.storage.CreateAgent(t.Context(), agent); err != nil {
		t.Fatal(err)
	}
	cp.dispatched.set(t.Context(), agent.Id, render.Merge(cp.render.MatchedProfileStates(t.Context(), agent, true)))
	t.Cleanup(func() { db.Exec(`DELETE FROM dispatched_state WHERE agent_id = $1`, agent.Id) })

	if report := plan(t, cp, org, "main"); report.Changed != 0 {
		t.Errorf("planning the converged commit reported changes: %+v", report.Agents)
	} else if report.Matched != 1 {
		t.Errorf("matched %d agent(s), want 1", report.Matched)
	}

	branch(t, repo, "feature")
	testrepo.Write(t, repo, map[string]string{
		"konfig.hcl":       planManifestV2,
		"profiles/web.hcl": planDocumentV2,
	})
	testrepo.Commit(t, repo, "the change under review")

	report := plan(t, cp, org, "feature")

	if report.Changed != 1 || len(report.Agents) != 1 {
		t.Fatalf("the branch was not reported as changing anything: %+v", report)
	}
	if report.Sha == "" {
		t.Error("the report does not say which commit was planned")
	}

	actions := map[string]string{}
	for _, change := range report.Agents[0].Changes {
		actions[change.Id] = change.Action
	}
	for id, want := range map[string]string{
		"file.banner":   "changed",
		"package.nginx": "removed",
		"service.nginx": "added",
	} {
		if got := actions[id]; got != want {
			t.Errorf("%s: %q, want %q (all: %v)", id, got, want, actions)
		}
	}

	values, err := queries.ListValues(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 1 || values[0].Data["greeting"] != "hello" {
		t.Errorf("planning a branch changed the organisation's configuration: %+v", values)
	}
}

// A ref that does not exist is a client error naming the ref, not a 500: the
// usual cause is a typo or a branch that was deleted after CI queued the job.
func TestPlanRejectsAnUnknownRef(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('plan-badref') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM git_sources WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := testrepo.Build(t, map[string]string{"konfig.hcl": planManifestV1, "profiles/web.hcl": planDocumentV1})
	if err := queries.PutGitSource(t.Context(), db, org, repo, "main"); err != nil {
		t.Fatal(err)
	}

	recorder := planRequest(t, cp, org, "no-such-branch")
	if recorder.Code != 400 {
		t.Errorf("an unknown ref returned %d, want 400", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "no-such-branch") {
		t.Errorf("the error does not name the ref: %s", recorder.Body.String())
	}
}

// An organisation with no git source has nothing to plan, and says so rather
// than reporting an empty plan that would read as "no changes".
func TestPlanWithoutAGitSource(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('plan-nosource') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DELETE FROM organisations WHERE id = $1`, org) })

	if recorder := planRequest(t, cp, org, "main"); recorder.Code != 404 {
		t.Errorf("planning without a git source returned %d, want 404", recorder.Code)
	}
}

// plan calls the endpoint and decodes its report, failing the test on anything
// but a 200.
func plan(t *testing.T, cp *Controlplane, org uuid.UUID, ref string) planReport {
	t.Helper()

	recorder := planRequest(t, cp, org, ref)
	if recorder.Code != 200 {
		t.Fatalf("plan %s returned %d: %s", ref, recorder.Code, recorder.Body.String())
	}

	var report planReport
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatalf("decoding the report: %v\n%s", err, recorder.Body.String())
	}
	return report
}

// planRequest drives the handler with an authenticated caller's organisation in
// context, the way the middleware would.
func planRequest(t *testing.T, cp *Controlplane, org uuid.UUID, ref string) *httptest.ResponseRecorder {
	t.Helper()

	body := strings.NewReader(`{"ref":"` + ref + `"}`)
	request := httptest.NewRequest("POST", "/plan", body)
	ctx := context.WithValue(request.Context(), middlewares.OrganisationClaim, org.String())
	request = request.WithContext(ctx)

	recorder := httptest.NewRecorder()
	cp.planRef(recorder, request)
	return recorder
}

// branch creates and checks out a branch in a repo.
func branch(t *testing.T, dir, name string) {
	t.Helper()

	command := exec.Command("git", "-C", dir, "checkout", "-b", name)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git checkout -b %s: %v\n%s", name, err, output)
	}
}
