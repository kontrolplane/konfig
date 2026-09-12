package queries

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Profiles are the configuration itself: a profile that comes back different
// from the way it went in is a fleet converged to something nobody wrote. The
// selector and the includes are the parts most at risk, because both travel
// through JSON columns and a scan that dropped either would still return a
// plausible-looking profile.

func webSelector() types.Selector {
	return types.Selector{Requirements: []types.Requirement{
		{Fact: "role", Operator: types.OperatorEquals, Value: "web"},
		{Fact: "os", Operator: types.OperatorIn, Values: []string{"debian", "ubuntu"}},
	}}
}

// The full round trip, including the fields that are easy to lose: a selector
// with two requirements of different shapes, an include with arguments, and a
// document path, which is what lets the console say where a read-only object is
// declared.
func TestProfileRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_profile_test")

	id, err := CreateProfile(t.Context(), db, CreateProfileParams{
		OrganisationId: mine,
		Name:           "web",
		Selector:       webSelector(),
		Document:       `file "motd" {}`,
		DocumentPath:   "profiles/web.hcl",
		Includes:       []types.Include{{Module: "nginx", Args: map[string]string{"port": "80"}}},
		Priority:       10,
	})
	if err != nil {
		t.Fatal(err)
	}

	profile, err := GetProfile(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}

	if profile.Name != "web" || profile.Document != `file "motd" {}` || profile.DocumentPath != "profiles/web.hcl" {
		t.Errorf("profile = %+v, want the one that was written", profile)
	}
	if profile.Priority != 10 {
		t.Errorf("priority = %d, want 10", profile.Priority)
	}
	if profile.OrganisationId != mine {
		t.Errorf("organisation = %s, want %s", profile.OrganisationId, mine)
	}
	if len(profile.Selector.Requirements) != 2 {
		t.Fatalf("selector = %+v, want both requirements", profile.Selector)
	}
	if got := profile.Selector.Requirements[1].Values; len(got) != 2 || got[0] != "debian" {
		t.Errorf("the `in` requirement lost its values: %+v", profile.Selector.Requirements[1])
	}
	if len(profile.Includes) != 1 || profile.Includes[0].Args["port"] != "80" {
		t.Errorf("includes = %+v, want the module and its arguments", profile.Includes)
	}
	if profile.CreatedAt.IsZero() || profile.UpdatedAt.IsZero() {
		t.Error("the timestamps were not set by the database defaults")
	}
}

// A profile with no selector and no includes is the common case - a document
// that applies to everything - and both columns are NOT NULL. A nil slice
// marshalled straight through would be a JSON `null` the scan cannot unmarshal
// into a list, so the write side has to turn it into an empty array.
func TestProfileZeroValuesRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_profile_zero_test")

	id, err := CreateProfile(t.Context(), db, CreateProfileParams{OrganisationId: mine, Name: "bare", Document: ""})
	if err != nil {
		t.Fatal(err)
	}

	profile, err := GetProfile(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if profile.Includes == nil {
		t.Error("includes came back nil: the console renders a list here and a null is a client-side crash")
	}
	if len(profile.Includes) != 0 || len(profile.Selector.Requirements) != 0 {
		t.Errorf("an empty profile came back with contents: %+v", profile)
	}
	if profile.Document != "" || profile.DocumentPath != "" {
		t.Errorf("empty strings did not survive: %q / %q", profile.Document, profile.DocumentPath)
	}
	if profile.Priority != 0 {
		t.Errorf("priority = %d, want the zero that was written", profile.Priority)
	}
}

// Every read and write is scoped, and the scoping is in the SQL rather than in a
// check the caller can forget. A profile is a configuration document: reading
// another tenant's is a disclosure, and updating or deleting one is a change to
// a fleet the caller does not operate.
func TestProfileIsScopedToItsOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_profile_scope_test")

	id, err := CreateProfile(t.Context(), db, CreateProfileParams{OrganisationId: mine, Name: "web", Document: "secret"})
	if err != nil {
		t.Fatal(err)
	}

	t.Run("get", func(t *testing.T) {
		if _, err := GetProfile(t.Context(), db, id, theirs); err == nil {
			t.Error("another organisation read a profile")
		}
	})

	t.Run("update", func(t *testing.T) {
		err := UpdateProfile(t.Context(), db, id, theirs, UpdateProfileParams{Name: "hijacked"})
		if err == nil {
			t.Error("another organisation updated a profile")
		}
		profile, readErr := GetProfile(t.Context(), db, id, mine)
		if readErr != nil {
			t.Fatal(readErr)
		}
		if profile.Name != "web" {
			t.Errorf("the profile was changed anyway: %q", profile.Name)
		}
	})

	t.Run("delete", func(t *testing.T) {
		// DeleteProfile reports no error for a row it did not delete, so the
		// assertion is that the row survived rather than that the call failed.
		if err := DeleteProfile(t.Context(), db, id, theirs); err != nil {
			t.Fatal(err)
		}
		if _, err := GetProfile(t.Context(), db, id, mine); err != nil {
			t.Error("another organisation deleted a profile")
		}
	})

	t.Run("list", func(t *testing.T) {
		if _, err := CreateProfile(t.Context(), db, CreateProfileParams{OrganisationId: theirs, Name: "theirs", Document: ""}); err != nil {
			t.Fatal(err)
		}
		profiles, err := ListProfiles(t.Context(), db, mine)
		if err != nil {
			t.Fatal(err)
		}
		for _, profile := range profiles {
			if profile.OrganisationId != mine {
				t.Errorf("listed another organisation's profile: %+v", profile)
			}
		}
	})
}

// Lowest priority first, then name. This is not cosmetic: ListProfiles is the
// order Merge consumes, so a higher-priority profile has to arrive last to win
// the conflict. Ordering in the caller instead would put the merge result at the
// mercy of whatever order postgres felt like returning.
func TestListProfilesOrdersForTheMerge(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_profile_order_test")

	seed := []CreateProfileParams{
		{OrganisationId: mine, Name: "zulu", Priority: 0},
		{OrganisationId: mine, Name: "alpha", Priority: 0},
		{OrganisationId: mine, Name: "override", Priority: 100},
	}
	for _, args := range seed {
		if _, err := CreateProfile(t.Context(), db, args); err != nil {
			t.Fatal(err)
		}
	}

	profiles, err := ListProfiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}

	var order []string
	for _, profile := range profiles {
		order = append(order, profile.Name)
	}
	if want := "alpha,zulu,override"; strings.Join(order, ",") != want {
		t.Errorf("order = %v, want %s: the highest priority must merge last or it cannot win", order, want)
	}
}

// An empty organisation lists an empty slice rather than nil. The console reads
// this as a JSON array and iterates it; a `null` on the wire is a crash on a page
// that has nothing on it yet, which is the first page a new tenant sees.
func TestListProfilesReturnsAnEmptySlice(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_profile_empty_test")

	profiles, err := ListProfiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if profiles == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null and the console iterates it")
	}
	if len(profiles) != 0 {
		t.Errorf("a fresh organisation has %d profiles", len(profiles))
	}
}

// Not-found is an error rather than a zero-valued profile, so a handler cannot
// serve an empty document as though it were the configuration.
func TestGetProfileReportsNotFound(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_profile_missing_test")

	id, err := CreateProfile(t.Context(), db, CreateProfileParams{OrganisationId: mine, Name: "web"})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteProfile(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}

	if _, err := GetProfile(t.Context(), db, id, mine); err == nil {
		t.Error("a deleted profile still reads")
	}
	if err := UpdateProfile(t.Context(), db, id, mine, UpdateProfileParams{Name: "x"}); err == nil {
		t.Error("updating a deleted profile reported success: the caller cannot tell a write from a no-op")
	}
}
