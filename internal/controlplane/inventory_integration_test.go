package controlplane

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/controlplane/advisories"
	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// The exposure path end to end: a `query packages` result lands as an inventory,
// the inventory is asked about, and the report says what it can and cannot vouch
// for.
//
// The unit tests cover the advisory client and the storage. What only this can
// cover is the seam - that the result handler recognises an inventory at all,
// that the report's coverage numbers describe the fleet rather than the answer,
// and that the three ways of having nothing to show stay distinguishable.

// inventoryFixture builds a controlplane with a database, an agent, and a
// stubbed advisory service.
func inventoryFixture(t *testing.T, advisory http.Handler) (*Controlplane, uuid.UUID, *httptest.Server) {

	t.Helper()

	db := testdb.Open(t)

	// The organisation and the agent both have to exist in the database, not only
	// in the fake.
	//
	// Agents live in fake storage here, but the inventory this fixture is about
	// is written through pkg/queries to the real one - and since 0019
	// agent_inventory has foreign keys onto both agents and organisations. An
	// invented uuid means every ReplaceInventory in these tests is rejected, the
	// inventory silently never lands, and the assertions fail on an empty report
	// rather than on the thing they are testing.
	//
	// The same was true of the agent itself, which this fixture created only in
	// the fake: the organisation half of that constraint was handled and the
	// agent half was not, so the inventory was still rejected and the tests still
	// read an empty list. Both keys, or neither works.
	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('inventory-fixture') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DELETE FROM organisations WHERE id = $1`, org) })

	if _, err := db.Exec(
		`INSERT INTO agents (id, name, status, last_seen, organisation_id)
		 VALUES ('web-01', 'web-01', 'online', now(), $1)`, org); err != nil {
		t.Fatalf("seeding the agent: %v", err)
	}

	server := httptest.NewServer(advisory)
	t.Cleanup(server.Close)

	t.Setenv("KONFIG_ADVISORIES_ENABLED", "true")
	t.Setenv("KONFIG_ADVISORIES_URL", server.URL)

	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	agent := &types.Agent{
		Id: "web-01", Name: "web-01", OrganisationId: org,
		Status: types.AgentStatusOnline, LastSeen: time.Now(),
	}
	if err := cp.storage.CreateAgent(t.Context(), agent); err != nil {
		t.Fatal(err)
	}
	// No inventory cleanup needed: removing the organisation cascades to the
	// agent, and the agent to everything recorded about it.

	return cp, org, server
}

// packagesReport is what an agent's `query packages` sends back.
func packagesReport(rows ...map[string]string) json.RawMessage {
	blob, _ := json.Marshal(map[string]any{"query": "packages", "rows": rows})
	return blob
}

func debianRow(name, version string) map[string]string {
	return map[string]string{"ecosystem": "Debian:12", "package": name, "version": version}
}

// A stub that reports one advisory against the first package it is asked about.
func oneAdvisory(t *testing.T) http.HandlerFunc {

	t.Helper()

	return func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/vulns/") {
			json.NewEncoder(w).Encode(map[string]any{
				"id":                strings.TrimPrefix(r.URL.Path, "/v1/vulns/"),
				"summary":           "a problem in openssl",
				"aliases":           []string{"CVE-2024-1234"},
				"database_specific": map[string]string{"severity": "HIGH"},
			})
			return
		}

		var request struct {
			Queries []struct {
				Package struct {
					Name string `json:"name"`
				} `json:"package"`
			} `json:"queries"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("the advisory stub got an unreadable request: %v", err)
		}

		results := make([]map[string]any, len(request.Queries))
		for index, query := range request.Queries {
			if query.Package.Name == "openssl" {
				results[index] = map[string]any{"vulns": []map[string]string{{"id": "DSA-5555-1"}}}
				continue
			}
			results[index] = map[string]any{}
		}
		json.NewEncoder(w).Encode(map[string]any{"results": results})
	}
}

func readReport(t *testing.T, cp *Controlplane, org uuid.UUID, query string) types.VulnerabilityReport {

	t.Helper()

	request := httptest.NewRequest("GET", "/vulnerabilities"+query, nil)
	ctx := context.WithValue(request.Context(), middlewares.OrganisationClaim, org.String())
	recorder := httptest.NewRecorder()

	cp.vulnerabilities(recorder, request.WithContext(ctx))

	if recorder.Code != http.StatusOK {
		t.Fatalf("GET /vulnerabilities = %d: %s", recorder.Code, recorder.Body.String())
	}

	var report types.VulnerabilityReport
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatalf("decoding the report: %v", err)
	}
	return report
}

// The whole path, in the order it happens on a real fleet.
//
// Before any inventory: enabled, no coverage, and it says so rather than
// looking like a clean fleet. The agent runs `query packages`, and its
// result becomes the inventory. The hosts are the answer, not a count: a
// row an operator cannot act on is a row that should not be there. The
// question an operator actually arrives with is a CVE number, which is
// rarely the advisory's own id.
func TestAQueryResultBecomesAnExposureAnswer(t *testing.T) {

	cp, org, server := inventoryFixture(t, oneAdvisory(t))

	empty := readReport(t, cp, org, "")
	if !empty.Enabled {
		t.Fatal("lookup is off with the switch set")
	}
	if empty.Source != server.URL {
		t.Errorf("source = %q, want the configured service so a relayed verdict is not read as konfig's own", empty.Source)
	}
	if empty.InventoriedHosts != 0 || empty.TotalHosts != 1 {
		t.Errorf("coverage before any inventory = %d/%d, want 0/1", empty.InventoriedHosts, empty.TotalHosts)
	}
	if len(empty.Vulnerabilities) != 0 {
		t.Errorf("advisories with no inventory: %+v", empty.Vulnerabilities)
	}

	cp.recordInventory(t.Context(), &types.Task{
		AgentId: "web-01", TaskType: "query",
		Report: packagesReport(debianRow("openssl", "3.0.11-1"), debianRow("curl", "7.88.1-10")),
	}, org)

	held, err := queries.AgentInventory(t.Context(), cp.authDB, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 2 {
		t.Fatalf("the inventory did not land: %+v", held)
	}

	report := readReport(t, cp, org, "")

	if report.InventoriedHosts != 1 || report.TotalHosts != 1 {
		t.Errorf("coverage = %d/%d, want 1/1", report.InventoriedHosts, report.TotalHosts)
	}
	if report.OldestCollected == "" {
		t.Error("no collection time, so a reader cannot tell a fresh answer from a stale one")
	}
	if len(report.Vulnerabilities) != 1 {
		t.Fatalf("got %d advisories, want the one against openssl: %+v", len(report.Vulnerabilities), report.Vulnerabilities)
	}

	advisory := report.Vulnerabilities[0]
	if advisory.Id != "DSA-5555-1" || advisory.Package != "openssl" || advisory.Version != "3.0.11-1" {
		t.Errorf("the row does not say what matched: %+v", advisory)
	}
	if len(advisory.Agents) != 1 || advisory.Agents[0] != "web-01" {
		t.Errorf("affected hosts = %v, want web-01", advisory.Agents)
	}
	if advisory.Severity != "HIGH" || advisory.Summary == "" {
		t.Errorf("the advisory carries no detail: %+v", advisory)
	}

	byCVE := readReport(t, cp, org, "?id=CVE-2024-1234")
	if len(byCVE.Vulnerabilities) != 1 {
		t.Errorf("a search by CVE alias found %d rows, want 1", len(byCVE.Vulnerabilities))
	}
	byLowerCase := readReport(t, cp, org, "?id=cve-2024-1234")
	if len(byLowerCase.Vulnerabilities) != 1 {
		t.Error("a CVE pasted in lower case found nothing")
	}
	byNothing := readReport(t, cp, org, "?id=CVE-1999-0001")
	if len(byNothing.Vulnerabilities) != 0 {
		t.Errorf("a CVE nothing matches returned %+v", byNothing.Vulnerabilities)
	}
}

// The result handler must not treat every query as an inventory, and must not
// let an empty or unreadable report replace a real one - a host with two
// thousand packages turning into a host with nothing to patch is the quiet
// version of this feature being wrong.
//
// A converge report, which is a StateReport rather than a query at all. A
// packages query that came back with nothing, which the agent refuses to
// send: an empty list here is a truncated report, not a host with no
// software.
func TestOnlyAPackagesQueryBecomesAnInventory(t *testing.T) {

	cp, org, _ := inventoryFixture(t, oneAdvisory(t))

	cp.recordInventory(t.Context(), &types.Task{
		AgentId: "web-01", TaskType: "query",
		Report: packagesReport(debianRow("openssl", "3.0.11-1")),
	}, org)

	notInventories := []*types.Task{
		{AgentId: "web-01", TaskType: "query", Report: json.RawMessage(`{"query":"disk","rows":[{"mount_point":"/"}]}`)},
		{AgentId: "web-01", TaskType: "state", Report: json.RawMessage(`{"results":[],"changed":0}`)},
		{AgentId: "web-01", TaskType: "query", Report: packagesReport()},
		{AgentId: "web-01", TaskType: "query", Report: json.RawMessage(`{not json`)},
		{AgentId: "web-01", TaskType: "query"},
	}

	for _, task := range notInventories {
		cp.recordInventory(t.Context(), task, org)
	}

	held, err := queries.AgentInventory(t.Context(), cp.authDB, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 1 || held[0].Package != "openssl" {
		t.Errorf("the real inventory was replaced by something that is not one: %+v", held)
	}
}

// An advisory service that cannot be reached must produce a stated failure with
// the coverage numbers intact, not an empty list and not a broken page.
func TestAFailedLookupSaysSoAndKeepsTheCoverage(t *testing.T) {

	cp, org, _ := inventoryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "down", http.StatusBadGateway)
	}))

	cp.recordInventory(t.Context(), &types.Task{
		AgentId: "web-01", TaskType: "query",
		Report: packagesReport(debianRow("openssl", "3.0.11-1")),
	}, org)

	report := readReport(t, cp, org, "")

	if report.Error == "" {
		t.Error("a failed lookup reported no error, so an empty list reads as a clean fleet")
	}
	if report.InventoriedHosts != 1 {
		t.Errorf("the coverage numbers were lost with the failure: %d", report.InventoriedHosts)
	}
	if len(report.Vulnerabilities) != 0 {
		t.Errorf("a failed lookup produced rows: %+v", report.Vulnerabilities)
	}
}

// With lookup off, the report says that in as many words. This is the difference
// between "no answer" and "no vulnerabilities", and it is the whole reason the
// report is a report rather than a list.
func TestWithLookupOffTheReportSaysSoRatherThanNothing(t *testing.T) {

	db := testdb.Open(t)
	org := uuid.New()

	t.Setenv("KONFIG_ADVISORIES_ENABLED", "")

	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	report := readReport(t, cp, org, "")

	if report.Enabled {
		t.Error("lookup reports itself enabled with nothing configured")
	}
	if report.Error == "" || !strings.Contains(report.Error, "not configured") {
		t.Errorf("the report does not say lookup is off: %q", report.Error)
	}
	if report.Source != "" {
		t.Errorf("a disabled report names a source: %q", report.Source)
	}
}

// /vulnerabilities keeps answering while the feature is off - it is how the
// console and the CLI learn that it is off - but nothing else does.
//
// The inventory read is the rest of the feature, and it is gated by the same
// switch: the patch page, the per-host packages tab and `konfig inventory` are
// one feature asked from three places, and a deployment that never opted in
// should not find two of the three answering anyway.
//
// On, which is what the fixture sets: the read answers. Off: not found, and
// it names the switch. A bare 404 on a route the documentation describes is
// indistinguishable from a broken deployment.
func TestWithLookupOffTheInventoryReadIsNotThere(t *testing.T) {

	read := func(cp *Controlplane, org uuid.UUID) *httptest.ResponseRecorder {
		request := httptest.NewRequest("GET", "/agents/web-01/inventory", nil)
		request = mux.SetURLVars(request, map[string]string{"id": "web-01"})
		ctx := context.WithValue(request.Context(), middlewares.OrganisationClaim, org.String())
		recorder := httptest.NewRecorder()
		cp.listInventory(recorder, request.WithContext(ctx))
		return recorder
	}

	cp, org, _ := inventoryFixture(t, oneAdvisory(t))
	if recorder := read(cp, org); recorder.Code != http.StatusOK {
		t.Fatalf("with the feature on, the inventory read = %d: %s", recorder.Code, recorder.Body.String())
	}

	t.Setenv("KONFIG_ADVISORIES_ENABLED", "")
	cp.advisories = advisories.New()

	recorder := read(cp, org)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("with the feature off, the inventory read = %d, want 404", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "KONFIG_ADVISORIES_ENABLED") {
		t.Errorf("the 404 does not name the switch: %q", recorder.Body.String())
	}
}

// One organisation's exposure answer must not carry another's hosts.
func TestAnExposureAnswerIsScopedToItsOrganisation(t *testing.T) {

	cp, ours, _ := inventoryFixture(t, oneAdvisory(t))
	theirs := uuid.New()

	cp.recordInventory(t.Context(), &types.Task{
		AgentId: "web-01", TaskType: "query",
		Report: packagesReport(debianRow("openssl", "3.0.11-1")),
	}, ours)

	report := readReport(t, cp, theirs, "")

	if len(report.Vulnerabilities) != 0 {
		t.Errorf("another organisation's exposure leaked: %+v", report.Vulnerabilities)
	}
	if report.InventoriedHosts != 0 {
		t.Errorf("another organisation's coverage leaked: %d hosts", report.InventoriedHosts)
	}
}
