package queries

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/google/uuid"
)

// GetUser is what every authenticated request resolves its session against, so
// the two things that matter are that it round-trips the profile faithfully and
// that a user id nobody issued reports sql.ErrNoRows - the handler turns that
// into a 401, and anything else there would turn a stale session into a 500.

// The nullable columns are the interesting half. first_name, last_name, avatar
// and avatar_color are all NULL for a user created by an OAuth provider that gave
// none of them, and the query coalesces each to "": the console renders these
// straight into the page, and a null would print as such.
func TestGetUserCoalescesTheNullableProfileFields(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_user_test")

	var id uuid.UUID
	err := db.QueryRow(
		`INSERT INTO users (organisation_id, email, provider, provider_user_id) VALUES ($1, 'ops@example.com', 'github', '1') RETURNING id`,
		mine,
	).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}

	user, err := GetUser(t.Context(), db, id)
	if err != nil {
		t.Fatal(err)
	}
	if user.Id != id || user.Email != "ops@example.com" || user.OrganisationId != mine {
		t.Errorf("user = %+v, want the one that was created", user)
	}
	if user.Role != "owner" {
		t.Errorf("role = %q, want the owner default", user.Role)
	}
	if user.FirstName != "" || user.LastName != "" || user.Avatar != "" || user.AvatarColor != "" {
		t.Errorf("a NULL profile field came back as something other than an empty string: %+v", user)
	}
	if user.Provider != "github" || user.ProviderUserId != "1" {
		t.Errorf("the provider identity did not round trip: %q / %q", user.Provider, user.ProviderUserId)
	}
	if user.CreatedAt.IsZero() || user.UpdatedAt.IsZero() {
		t.Error("the timestamps were not set by the database defaults")
	}
}

// A user id that resolves to nothing is sql.ErrNoRows, wrapped but unwrappable,
// because the handler distinguishes it from a database failure: one is a stale
// session and a 401, the other is a 500.
func TestGetUserReportsNoRowsForAStranger(t *testing.T) {

	db, _, _ := twoOrgs(t, "konfig_queries_user_missing_test")

	_, err := GetUser(t.Context(), db, uuid.New())
	if !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("err = %v, want sql.ErrNoRows so a stale session is a 401 rather than a 500", err)
	}
}

// The update is partial by design: the name form, the avatar control and the
// colour picker each PATCH only their own field, and a nil there has to mean
// "leave it" rather than "clear it". A full-row update would have the colour
// picker wipe the user's name.
func TestUpdateUserLeavesOmittedFieldsAlone(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_user_update_test")

	id := newUser(t, db, mine, "ops@example.com", "owner")

	first, last := "Ada", "Lovelace"
	updated, err := UpdateUser(t.Context(), db, id, UpdateUserParams{FirstName: &first, LastName: &last})
	if err != nil {
		t.Fatal(err)
	}
	if updated.FirstName != "Ada" || updated.LastName != "Lovelace" {
		t.Fatalf("the name did not land: %+v", updated)
	}

	colour := "#ff0000"
	updated, err = UpdateUser(t.Context(), db, id, UpdateUserParams{AvatarColor: &colour})
	if err != nil {
		t.Fatal(err)
	}
	if updated.AvatarColor != "#ff0000" {
		t.Errorf("avatar colour = %q, want the one that was set", updated.AvatarColor)
	}
	if updated.FirstName != "Ada" || updated.LastName != "Lovelace" {
		t.Errorf("the colour picker wiped the name: %+v", updated)
	}

	// The read-back has to agree with the value the update returned, or the
	// console shows one thing and the next page load shows another.
	stored, err := GetUser(t.Context(), db, id)
	if err != nil {
		t.Fatal(err)
	}
	if stored.FirstName != updated.FirstName || stored.AvatarColor != updated.AvatarColor {
		t.Errorf("the returned user and the stored one disagree: %+v vs %+v", updated, stored)
	}
	if !stored.UpdatedAt.After(stored.CreatedAt) && !stored.UpdatedAt.Equal(stored.CreatedAt) {
		t.Errorf("updated_at (%v) predates created_at (%v)", stored.UpdatedAt, stored.CreatedAt)
	}
}

// Clearing a field is done by sending an empty string, not by omitting it, and
// the two have to stay distinguishable: a user removing their avatar sends "",
// and a form that did not touch the avatar sends nothing at all.
func TestUpdateUserCanClearAFieldWithAnEmptyString(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_user_clear_test")

	id := newUser(t, db, mine, "ops@example.com", "owner")

	avatar := "https://example.com/a.png"
	if _, err := UpdateUser(t.Context(), db, id, UpdateUserParams{Avatar: &avatar}); err != nil {
		t.Fatal(err)
	}

	empty := ""
	updated, err := UpdateUser(t.Context(), db, id, UpdateUserParams{Avatar: &empty})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Avatar != "" {
		t.Errorf("avatar = %q, want it cleared: an empty string is a value, not an omission", updated.Avatar)
	}
}

// Updating a user that does not exist is an error rather than a zero-valued user,
// so a handler cannot answer a PATCH with a blank profile and a 200.
func TestUpdateUserReportsAMissingUser(t *testing.T) {

	db, _, _ := twoOrgs(t, "konfig_queries_user_update_missing_test")

	name := "Ada"
	if _, err := UpdateUser(t.Context(), db, uuid.New(), UpdateUserParams{FirstName: &name}); err == nil {
		t.Error("updating a user that does not exist reported success")
	}
}

// One account per provider identity. Two rows for the same GitHub user would make
// the login lookup ambiguous, and whichever row it found first would decide which
// organisation the person landed in.
func TestUserProviderIdentityIsUnique(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_user_unique_test")

	_, err := db.Exec(`INSERT INTO users (organisation_id, email, provider, provider_user_id) VALUES ($1, 'a@example.com', 'github', '1')`, mine)
	if err != nil {
		t.Fatal(err)
	}

	_, err = db.Exec(`INSERT INTO users (organisation_id, email, provider, provider_user_id) VALUES ($1, 'b@example.com', 'github', '1')`, theirs)
	if err == nil {
		t.Error("the same provider identity was accepted twice: a login could land in either organisation")
	}

	_, err = db.Exec(`INSERT INTO users (organisation_id, email, provider, provider_user_id) VALUES ($1, 'a@example.com', 'github', '2')`, theirs)
	if err == nil {
		t.Error("the same email was accepted twice: email is the identity an invitation is addressed to")
	}
}
