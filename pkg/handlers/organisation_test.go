package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The role field is a string off the wire that becomes an authorisation
// decision, so the allowed set has to be closed. An unknown role stored here
// fails IsOrgManager, which locks the member out of everything a manager can do
// with no way back short of SQL - and a role like "Owner" would be a silent
// demotion nobody notices until they need the permission.
func TestUpdateMemberRoleRejectsUnknownRoles(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_role_values_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)
	memberId := newUser(t, db, organisationId, "member@acme.example", types.RoleMember)

	cases := []struct {
		name string
		body string
		want int
	}{
		{"malformed json", `{"role":`, http.StatusBadRequest},
		{"missing role", `{}`, http.StatusBadRequest},
		{"unknown role", `{"role":"superuser"}`, http.StatusBadRequest},
		{"wrong case", `{"role":"Owner"}`, http.StatusBadRequest},
		{"empty role", `{"role":""}`, http.StatusBadRequest},
		{"admin", `{"role":"admin"}`, http.StatusOK},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := withVars(jsonRequestAs(ownerId, http.MethodPatch, "/organisation/members/x", tc.body), map[string]string{"user_id": memberId.String()})
			recorder := httptest.NewRecorder()

			UpdateMemberRole(db)(recorder, request)

			if recorder.Code != tc.want {
				t.Errorf("status = %d, want %d: %q", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}

	var role string
	if err := db.QueryRow(`SELECT role FROM users WHERE id = $1`, memberId).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if role != types.RoleAdmin {
		t.Errorf("role = %q, want only the accepted change to have landed", role)
	}
}

// Owner is the role that can grant owner, and an admin holding the manager gate
// must not be able to promote themselves through it. Without this check the
// admin/owner distinction is decorative: any admin is one PATCH away from owner.
func TestUpdateMemberRoleGuardsTheOwnerRole(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_owner_grant_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)
	adminId := newUser(t, db, organisationId, "admin@acme.example", types.RoleAdmin)
	memberId := newUser(t, db, organisationId, "member@acme.example", types.RoleMember)

	t.Run("an admin cannot grant owner", func(t *testing.T) {

		request := withVars(jsonRequestAs(adminId, http.MethodPatch, "/organisation/members/x", `{"role":"owner"}`), map[string]string{"user_id": memberId.String()})
		recorder := httptest.NewRecorder()

		UpdateMemberRole(db)(recorder, request)

		if recorder.Code != http.StatusForbidden {
			t.Errorf("status = %d, want 403", recorder.Code)
		}
	})

	t.Run("an admin cannot demote an owner", func(t *testing.T) {

		request := withVars(jsonRequestAs(adminId, http.MethodPatch, "/organisation/members/x", `{"role":"member"}`), map[string]string{"user_id": ownerId.String()})
		recorder := httptest.NewRecorder()

		UpdateMemberRole(db)(recorder, request)

		if recorder.Code != http.StatusForbidden {
			t.Errorf("status = %d, want 403", recorder.Code)
		}
		var role string
		if err := db.QueryRow(`SELECT role FROM users WHERE id = $1`, ownerId).Scan(&role); err != nil {
			t.Fatal(err)
		}
		if role != types.RoleOwner {
			t.Errorf("the owner was demoted to %q by an admin", role)
		}
	})

	t.Run("an owner can grant owner", func(t *testing.T) {

		request := withVars(jsonRequestAs(ownerId, http.MethodPatch, "/organisation/members/x", `{"role":"owner"}`), map[string]string{"user_id": memberId.String()})
		recorder := httptest.NewRecorder()

		UpdateMemberRole(db)(recorder, request)

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}
		var role string
		if err := db.QueryRow(`SELECT role FROM users WHERE id = $1`, memberId).Scan(&role); err != nil {
			t.Fatal(err)
		}
		if role != types.RoleOwner {
			t.Errorf("role = %q, want owner", role)
		}
	})
}

// An organisation with no owner cannot be administered at all - nobody left can
// grant the role back - so the last owner is a floor rather than a preference.
// Both routes out of ownership have to hold it: demotion and removal.
func TestTheLastOwnerCannotBeDemotedOrRemoved(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_last_owner_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)
	secondOwnerId := newUser(t, db, organisationId, "second@acme.example", types.RoleOwner)

	// With two owners the demotion is allowed: the guard is about the last one,
	// not about owners in general.
	request := withVars(jsonRequestAs(ownerId, http.MethodPatch, "/organisation/members/x", `{"role":"member"}`), map[string]string{"user_id": secondOwnerId.String()})
	recorder := httptest.NewRecorder()
	UpdateMemberRole(db)(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("demoting a second owner returned %d: %q", recorder.Code, recorder.Body.String())
	}

	// Now there is one, and it is the caller demoting themselves - the exact way
	// an organisation loses its last owner in practice.
	request = withVars(jsonRequestAs(ownerId, http.MethodPatch, "/organisation/members/x", `{"role":"member"}`), map[string]string{"user_id": ownerId.String()})
	recorder = httptest.NewRecorder()
	UpdateMemberRole(db)(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Errorf("demoting the last owner returned %d, want 400", recorder.Code)
	}

	var role string
	if err := db.QueryRow(`SELECT role FROM users WHERE id = $1`, ownerId).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if role != types.RoleOwner {
		t.Fatalf("the last owner is now %q; the organisation is unadministrable", role)
	}

	// Removal has to be refused for the same reason. The caller here is the
	// second (now demoted) member promoted back to admin, since RemoveMember
	// refuses self-removal before it ever reaches the last-owner check.
	if _, err := db.Exec(`UPDATE users SET role = $2 WHERE id = $1`, secondOwnerId, types.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	request = withVars(jsonRequestAs(secondOwnerId, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": ownerId.String()})
	recorder = httptest.NewRecorder()
	RemoveMember(db)(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Errorf("an admin removing an owner returned %d, want 403", recorder.Code)
	}

	// And an owner removing the last owner - themselves aside - is still refused.
	if _, err := db.Exec(`UPDATE users SET role = $2 WHERE id = $1`, secondOwnerId, types.RoleOwner); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE users SET role = $2 WHERE id = $1`, ownerId, types.RoleMember); err != nil {
		t.Fatal(err)
	}
	request = withVars(jsonRequestAs(ownerId, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": secondOwnerId.String()})
	recorder = httptest.NewRecorder()
	RemoveMember(db)(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Errorf("a member removing the last owner returned %d, want 403", recorder.Code)
	}
}

// Removing yourself would leave the console holding a session for a user who is
// no longer in the organisation it is showing, and if you are the only manager
// there is nobody left to undo it. Refused before anything else is checked.
func TestRemoveMemberRefusesSelfRemoval(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_self_removal_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	request := withVars(jsonRequestAs(ownerId, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": ownerId.String()})
	recorder := httptest.NewRecorder()

	RemoveMember(db)(recorder, request)

	if recorder.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", recorder.Code)
	}

	var organisation uuid.UUID
	if err := db.QueryRow(`SELECT organisation_id FROM users WHERE id = $1`, ownerId).Scan(&organisation); err != nil {
		t.Fatal(err)
	}
	if organisation != organisationId {
		t.Error("the caller ejected themselves")
	}
}

// A member id from the URL naming somebody in another organisation must read as
// not found, not as a member to act on. Both handlers load the target and
// compare its organisation to the caller's, and that comparison is the whole
// tenant boundary for membership management.
func TestMemberHandlersRefuseAnotherTenantsMember(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_member_tenant_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)

	globex := newOrganisation(t, db, "globex")
	stranger := newUser(t, db, globex, "member@globex.example", types.RoleMember)

	t.Run("role change", func(t *testing.T) {

		request := withVars(jsonRequestAs(acmeOwner, http.MethodPatch, "/organisation/members/x", `{"role":"admin"}`), map[string]string{"user_id": stranger.String()})
		recorder := httptest.NewRecorder()

		UpdateMemberRole(db)(recorder, request)

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", recorder.Code)
		}
		var role string
		if err := db.QueryRow(`SELECT role FROM users WHERE id = $1`, stranger).Scan(&role); err != nil {
			t.Fatal(err)
		}
		if role != types.RoleMember {
			t.Errorf("another tenant changed the role to %q", role)
		}
	})

	t.Run("removal", func(t *testing.T) {

		request := withVars(jsonRequestAs(acmeOwner, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": stranger.String()})
		recorder := httptest.NewRecorder()

		RemoveMember(db)(recorder, request)

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", recorder.Code)
		}
		var organisation uuid.UUID
		if err := db.QueryRow(`SELECT organisation_id FROM users WHERE id = $1`, stranger).Scan(&organisation); err != nil {
			t.Fatal(err)
		}
		if organisation != globex {
			t.Error("another tenant ejected the member")
		}
	})

	t.Run("unknown member", func(t *testing.T) {

		request := withVars(jsonRequestAs(acmeOwner, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": uuid.NewString()})
		recorder := httptest.NewRecorder()

		RemoveMember(db)(recorder, request)

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", recorder.Code)
		}
	})

	t.Run("malformed member id", func(t *testing.T) {

		for _, handler := range []func() *httptest.ResponseRecorder{
			func() *httptest.ResponseRecorder {
				recorder := httptest.NewRecorder()
				UpdateMemberRole(db)(recorder, withVars(jsonRequestAs(acmeOwner, http.MethodPatch, "/organisation/members/x", `{"role":"admin"}`), map[string]string{"user_id": "not-a-uuid"}))
				return recorder
			},
			func() *httptest.ResponseRecorder {
				recorder := httptest.NewRecorder()
				RemoveMember(db)(recorder, withVars(jsonRequestAs(acmeOwner, http.MethodDelete, "/organisation/members/x", ""), map[string]string{"user_id": "not-a-uuid"}))
				return recorder
			},
		} {
			if recorder := handler(); recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", recorder.Code)
			}
		}
	})
}

// The member list is the other paginated read and shares the Page<T> envelope
// with ListTeams. It is also the widest read a plain member gets - it names
// every colleague - so it stays inside the organisation the caller belongs to.
func TestGetMembersPaginatesWithinTheOrganisation(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_members_page_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	for index := range 4 {
		newUser(t, db, acme, fmt.Sprintf("member%d@acme.example", index), types.RoleMember)
	}

	globex := newOrganisation(t, db, "globex")
	newUser(t, db, globex, "stranger@globex.example", types.RoleOwner)

	read := func(query string) map[string]any {
		t.Helper()

		recorder := httptest.NewRecorder()
		GetMembers(db)(recorder, requestAs(acmeOwner, http.MethodGet, "/organisation/members"+query, nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("%s: status = %d: %q", query, recorder.Code, recorder.Body.String())
		}
		var envelope map[string]any
		decodeJSON(t, recorder, &envelope)

		return envelope
	}

	all := read("")
	if all["total"] != float64(5) {
		t.Errorf("total = %v, want the caller's five colleagues and no more", all["total"])
	}

	paged := read("?page=2&limit=2")
	if items, ok := paged["items"].([]any); !ok || len(items) != 2 {
		t.Errorf("page two holds %v, want two members", paged["items"])
	}
	if paged["limit"] != float64(2) || paged["page"] != float64(2) {
		t.Errorf("the envelope echoes page/limit as %v/%v", paged["page"], paged["limit"])
	}

	// The search runs against the stored emails, so a term matching only the
	// other tenant's member must find nothing rather than reach across.
	if hidden := read("?query=stranger"); hidden["total"] != float64(0) {
		t.Errorf("searching for another tenant's member found %v", hidden["total"])
	}
}
