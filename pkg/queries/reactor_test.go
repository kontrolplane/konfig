package queries

import (
	"testing"
)

// A reactor turns a fleet event into an action: a converge, a fleet function, or
// an outbound webhook. MatchReactors is the query the event loop runs on every
// event, so it is the one that decides what the fleet does on its own - a match
// that is too wide fires actions nobody asked for, and one that is too narrow
// makes the whole feature look broken with no error anywhere.

func TestReactorRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_reactor_test")

	id, err := CreateReactor(t.Context(), db, CreateReactorParams{
		OrganisationId: mine,
		Name:           "restart_nginx",
		Category:       "beacon",
		Event:          "nginx_down",
		Action:         "run",
		Function:       "service.restart",
		Args:           map[string]interface{}{"name": "nginx", "attempts": float64(3)},
		WebhookURL:     "",
	})
	if err != nil {
		t.Fatal(err)
	}

	reactor, err := GetReactor(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if reactor.Name != "restart_nginx" || reactor.Category != "beacon" || reactor.Event != "nginx_down" {
		t.Errorf("reactor = %+v, want the one that was created", reactor)
	}
	if reactor.Action != "run" || reactor.Function != "service.restart" {
		t.Errorf("the action did not round trip: %q / %q", reactor.Action, reactor.Function)
	}
	if reactor.Args["name"] != "nginx" || reactor.Args["attempts"] != float64(3) {
		t.Errorf("args = %+v: these are the arguments the fleet function is called with", reactor.Args)
	}
	if reactor.WebhookURL != "" {
		t.Errorf("webhook url = %q, want the empty one that was written", reactor.WebhookURL)
	}
}

// A reactor with no arguments is the normal case for a converge action, and the
// column is NOT NULL: a nil map has to be written as `{}` rather than a JSON
// null that will not scan back.
func TestReactorWithNoArgsRoundTrips(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_reactor_zero_test")

	id, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: mine, Name: "converge_all", Action: "converge"})
	if err != nil {
		t.Fatal(err)
	}

	reactor, err := GetReactor(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(reactor.Args) != 0 {
		t.Errorf("args = %+v, want none", reactor.Args)
	}
	if reactor.Category != "" || reactor.Event != "" {
		t.Errorf("the wildcard pattern did not survive: %q / %q", reactor.Category, reactor.Event)
	}
}

// The match rule: an empty category or event on a reactor is a wildcard for that
// field, and a set one has to match exactly. This is the only place the rule is
// written down, and every reaction the fleet takes on its own goes through it.
func TestMatchReactorsTreatsEmptyFieldsAsWildcards(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_reactor_match_test")

	seed := []CreateReactorParams{
		{OrganisationId: mine, Name: "exact", Category: "beacon", Event: "nginx_down", Action: "converge"},
		{OrganisationId: mine, Name: "any_event_in_category", Category: "beacon", Action: "converge"},
		{OrganisationId: mine, Name: "any_category_for_event", Event: "nginx_down", Action: "converge"},
		{OrganisationId: mine, Name: "everything", Action: "converge"},
		{OrganisationId: mine, Name: "other_event", Category: "beacon", Event: "disk_full", Action: "converge"},
		{OrganisationId: mine, Name: "other_category", Category: "agent", Event: "nginx_down", Action: "converge"},
		{OrganisationId: theirs, Name: "theirs", Category: "beacon", Event: "nginx_down", Action: "converge"},
	}
	for _, args := range seed {
		if _, err := CreateReactor(t.Context(), db, args); err != nil {
			t.Fatal(err)
		}
	}

	matched, err := MatchReactors(t.Context(), db, mine, "beacon", "nginx_down")
	if err != nil {
		t.Fatal(err)
	}

	got := map[string]bool{}
	for _, reactor := range matched {
		got[reactor.Name] = true
	}

	for _, name := range []string{"exact", "any_event_in_category", "any_category_for_event", "everything"} {
		if !got[name] {
			t.Errorf("%q did not match beacon/nginx_down, so a reaction the operator declared never fires", name)
		}
	}
	for _, name := range []string{"other_event", "other_category", "theirs"} {
		if got[name] {
			t.Errorf("%q matched beacon/nginx_down, so the fleet acts on an event the reactor was not written for", name)
		}
	}
	if len(matched) != 4 {
		t.Errorf("matched %d reactors, want 4: %+v", len(matched), got)
	}
}

// The match is scoped, and this is the sharpest scoping case in the package: a
// match does not return data, it *causes* an action. An unscoped match would run
// one tenant's fleet function across another tenant's hosts.
func TestMatchReactorsIsScopedToTheirOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_reactor_scope_test")

	if _, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: theirs, Name: "theirs", Action: "converge"}); err != nil {
		t.Fatal(err)
	}

	matched, err := MatchReactors(t.Context(), db, mine, "beacon", "nginx_down")
	if err != nil {
		t.Fatal(err)
	}
	if matched == nil {
		t.Fatal("nil rather than an empty slice: the event loop ranges over this for every event")
	}
	if len(matched) != 0 {
		t.Errorf("matched %+v, all of it another organisation's", matched)
	}
}

// Read, update and delete all refuse another organisation, and update and delete
// report not-found rather than reporting success for a row they never touched.
func TestReactorWritesAreScopedAndReportNotFound(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_reactor_write_test")

	id, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: mine, Name: "restart_nginx", Action: "converge"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := GetReactor(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation read a reactor")
	}
	if err := UpdateReactor(t.Context(), db, id, theirs, UpdateReactorParams{Name: "hijacked", Action: "webhook"}); err == nil {
		t.Error("another organisation updated a reactor")
	}
	if err := DeleteReactor(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation deleted a reactor")
	}

	reactor, err := GetReactor(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if reactor.Name != "restart_nginx" || reactor.Action != "converge" {
		t.Errorf("the reactor was changed anyway: %+v", reactor)
	}

	if err := DeleteReactor(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := GetReactor(t.Context(), db, id, mine); err == nil {
		t.Error("a deleted reactor still reads")
	}
	if err := DeleteReactor(t.Context(), db, id, mine); err == nil {
		t.Error("deleting a reactor twice reported success the second time")
	}
	if err := UpdateReactor(t.Context(), db, id, mine, UpdateReactorParams{Name: "gone", Action: "converge"}); err == nil {
		t.Error("updating a deleted reactor reported success")
	}
}

// One name per organisation: reactors are referenced by name in a job's trigger
// ("reactor restart_nginx"), so two of them would make an audit trail ambiguous
// about which one fired.
func TestReactorNamesAreUniquePerOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_reactor_unique_test")

	if _, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: mine, Name: "restart_nginx", Action: "converge"}); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: mine, Name: "restart_nginx", Action: "converge"}); err == nil {
		t.Error("the same reactor name was accepted twice in one organisation")
	}
	if _, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: theirs, Name: "restart_nginx", Action: "converge"}); err != nil {
		t.Errorf("another organisation could not use the same name: %v", err)
	}
}

func TestListReactorsOrdersByNameAndNeverReturnsNil(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_reactor_list_test")

	reactors, err := ListReactors(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if reactors == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}

	for _, name := range []string{"zulu", "alpha", "mike"} {
		if _, err := CreateReactor(t.Context(), db, CreateReactorParams{OrganisationId: mine, Name: name, Action: "converge"}); err != nil {
			t.Fatal(err)
		}
	}

	if reactors, err = ListReactors(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(reactors) != 3 {
		t.Fatalf("listed %d reactors, want 3", len(reactors))
	}
	if reactors[0].Name != "alpha" || reactors[1].Name != "mike" || reactors[2].Name != "zulu" {
		t.Errorf("order = %s, %s, %s; want them by name", reactors[0].Name, reactors[1].Name, reactors[2].Name)
	}
}
