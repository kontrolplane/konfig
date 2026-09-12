package queries

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Values are the data a config template renders against, merged lowest priority
// first exactly like profiles. There is no GetValue: the render path reads the
// whole set for an organisation and merges it, so the list *is* the read, and
// everything below is about that list being right.

func valueByName(values []types.Value, name string) (types.Value, bool) {
	for _, value := range values {
		if value.Name == name {
			return value, true
		}
	}
	return types.Value{}, false
}

// The round trip through both JSON columns. Data is a flat string map and a
// selector is a list of requirements; either coming back empty would render a
// template against nothing and produce a config that is syntactically fine and
// substantively wrong.
func TestValueRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_test")

	id, err := CreateValue(t.Context(), db, CreateValueParams{
		OrganisationId: mine,
		Name:           "defaults",
		Selector:       webSelector(),
		Data:           map[string]string{"port": "8080", "tier": "web"},
		Priority:       5,
	})
	if err != nil {
		t.Fatal(err)
	}

	values, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 1 {
		t.Fatalf("listed %d values, want 1", len(values))
	}

	value := values[0]
	if value.Id != id || value.Name != "defaults" || value.Priority != 5 {
		t.Errorf("value = %+v, want the one that was written", value)
	}
	if value.Data["port"] != "8080" || value.Data["tier"] != "web" {
		t.Errorf("data did not round trip: %+v", value.Data)
	}
	if len(value.Selector.Requirements) != 2 {
		t.Errorf("selector = %+v, want both requirements", value.Selector)
	}
}

// A value with no data and no selector is legitimate - a placeholder a sync
// created, or one whose keys were removed - and both columns are NOT NULL, so
// the write side has to send `{}` rather than a nil marshalled to `null`.
func TestValueZeroValuesRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_zero_test")

	if _, err := CreateValue(t.Context(), db, CreateValueParams{OrganisationId: mine, Name: "empty"}); err != nil {
		t.Fatal(err)
	}

	values, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 1 {
		t.Fatalf("listed %d values, want 1", len(values))
	}
	if len(values[0].Data) != 0 || len(values[0].Selector.Requirements) != 0 {
		t.Errorf("an empty value came back with contents: %+v", values[0])
	}
}

// The merge order, same rule as profiles: lowest priority first so the highest
// is applied last and wins. A value that merges in the wrong order silently
// hands a template the default where the override was meant to be.
func TestListValuesOrdersForTheMerge(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_order_test")

	seed := []CreateValueParams{
		{OrganisationId: mine, Name: "zulu", Priority: 0, Data: map[string]string{"port": "80"}},
		{OrganisationId: mine, Name: "alpha", Priority: 0, Data: map[string]string{"port": "81"}},
		{OrganisationId: mine, Name: "override", Priority: 100, Data: map[string]string{"port": "8443"}},
	}
	for _, args := range seed {
		if _, err := CreateValue(t.Context(), db, args); err != nil {
			t.Fatal(err)
		}
	}

	values, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 3 {
		t.Fatalf("listed %d values, want 3", len(values))
	}
	if values[0].Name != "alpha" || values[1].Name != "zulu" || values[2].Name != "override" {
		t.Errorf("order = %s, %s, %s; want alpha, zulu, override", values[0].Name, values[1].Name, values[2].Name)
	}
}

// One organisation's values must never reach another's render. A value carries
// deployment data - hostnames, ports, tiers - so a leak here ends up rendered
// into another tenant's configuration file.
func TestValuesAreScopedToTheirOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_value_scope_test")

	id, err := CreateValue(t.Context(), db, CreateValueParams{OrganisationId: mine, Name: "ours", Data: map[string]string{"secret": "ours"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := CreateValue(t.Context(), db, CreateValueParams{OrganisationId: theirs, Name: "theirs"}); err != nil {
		t.Fatal(err)
	}

	ours, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(ours) != 1 || ours[0].Name != "ours" {
		t.Errorf("listed %+v, want only this organisation's value", ours)
	}

	if err := UpdateValue(t.Context(), db, id, theirs, UpdateValueParams{Name: "hijacked"}); err == nil {
		t.Error("another organisation updated a value")
	}

	// DeleteValue reports no error for a row it did not delete, so the check is
	// that the row survived rather than that the call failed.
	if err := DeleteValue(t.Context(), db, id, theirs); err != nil {
		t.Fatal(err)
	}
	if ours, err = ListValues(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if _, found := valueByName(ours, "ours"); !found {
		t.Error("another organisation deleted a value")
	}
}

// Update replaces the whole row rather than merging into it, so a key removed
// from the config repo is removed here. A merge would keep a deleted key alive
// forever, which is the difference between config-as-code and config-as-history.
func TestUpdateValueReplacesRatherThanMerges(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_update_test")

	id, err := CreateValue(t.Context(), db, CreateValueParams{
		OrganisationId: mine, Name: "defaults",
		Data: map[string]string{"port": "80", "removed": "yes"},
	})
	if err != nil {
		t.Fatal(err)
	}

	err = UpdateValue(t.Context(), db, id, mine, UpdateValueParams{
		Name: "defaults", Data: map[string]string{"port": "8443"}, Priority: 3,
	})
	if err != nil {
		t.Fatal(err)
	}

	values, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	value, found := valueByName(values, "defaults")
	if !found {
		t.Fatal("the value disappeared on update")
	}
	if value.Data["port"] != "8443" {
		t.Errorf("port = %q, want the updated one", value.Data["port"])
	}
	if _, stale := value.Data["removed"]; stale {
		t.Error("a key dropped from the update survived: a removed key would outlive the config that declared it")
	}
	if value.Priority != 3 {
		t.Errorf("priority = %d, want 3", value.Priority)
	}
}

// Updating a value that is not there is an error rather than a silent no-op, so
// a sync cannot report success for a write that changed nothing.
func TestUpdateValueReportsNotFound(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_missing_test")

	id, err := CreateValue(t.Context(), db, CreateValueParams{OrganisationId: mine, Name: "gone"})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteValue(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}
	if err := UpdateValue(t.Context(), db, id, mine, UpdateValueParams{Name: "gone"}); err == nil {
		t.Error("updating a deleted value reported success")
	}
}

// Empty slice, not nil: the console iterates this on a page a new tenant sees
// before they have written anything.
func TestListValuesReturnsAnEmptySlice(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_value_empty_test")

	values, err := ListValues(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if values == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}
	if len(values) != 0 {
		t.Errorf("a fresh organisation has %d values", len(values))
	}
}
