package handlers

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// route names one handler well enough to drive it without a router: the method
// and path are cosmetic to the handler, but the mux vars are not - ids arrive
// through them, and a handler given none parses the empty string.
type route struct {
	name    string
	method  string
	target  string
	vars    map[string]string
	body    string
	handler func(db *sql.DB) http.HandlerFunc
}

// readRoutes are the handlers any authenticated member may call.
func readRoutes() []route {
	return []route{
		{"GetAgentTeams", http.MethodGet, "/agents/agent-1/teams", map[string]string{"id": "agent-1"}, "", GetAgentTeams},
		{"ListModules", http.MethodGet, "/modules", nil, "", ListModules},
		{"ListOrchestrations", http.MethodGet, "/orchestrations", nil, "", ListOrchestrations},
		{"GetOrchestration", http.MethodGet, "/orchestrations/x", map[string]string{"id": uuid.NewString()}, "", GetOrchestration},
		{"ListProfiles", http.MethodGet, "/profiles", nil, "", ListProfiles},
		{"GetAgentToken", http.MethodGet, "/agent-token", nil, "", GetAgentToken},
		{"ListReactors", http.MethodGet, "/reactors", nil, "", ListReactors},
		{"GetReactor", http.MethodGet, "/reactors/x", map[string]string{"id": uuid.NewString()}, "", GetReactor},
		{"ListSchedules", http.MethodGet, "/schedules", nil, "", ListSchedules},
		{"GetSchedule", http.MethodGet, "/schedules/x", map[string]string{"id": uuid.NewString()}, "", GetSchedule},
		{"ListSSHHosts", http.MethodGet, "/ssh-hosts", nil, "", ListSSHHosts},
		{"ListValues", http.MethodGet, "/values", nil, "", ListValues},
		{"ListFiles", http.MethodGet, "/files", nil, "", ListFiles},
		{"GetFile", http.MethodGet, "/files/app.conf", map[string]string{"name": "app.conf"}, "", GetFile},
		{"ListTeams", http.MethodGet, "/teams", nil, "", ListTeams},
		{"ListTeamMembers", http.MethodGet, "/teams/x/members", map[string]string{"team_id": uuid.NewString()}, "", ListTeamMembers},
		{"GetMembers", http.MethodGet, "/organisation/members", nil, "", GetMembers},
		{"GetGitSource", http.MethodGet, "/git-source", nil, "", GetGitSource},
	}
}

// managerRoutes are the handlers behind the owner/admin gate. Everything that
// changes who is in the organisation, what the fleet is told to do, or what the
// audit log says happened lives here.
func managerRoutes() []route {
	return []route{
		{"SetAgentTeams", http.MethodPut, "/agents/agent-1/teams", map[string]string{"id": "agent-1"}, `{"team_ids":[]}`, SetAgentTeams},
		{"ListAudit", http.MethodGet, "/audit", nil, "", ListAudit},
		{"RegenerateAgentToken", http.MethodPost, "/agent-token", nil, "", RegenerateAgentToken},
		{"PutGitSource", http.MethodPut, "/git-source", nil, `{"repo":"https://example.com/a.git"}`, PutGitSource},
		{"DeleteGitSource", http.MethodDelete, "/git-source", nil, "", DeleteGitSource},
		{"UploadFile", http.MethodPut, "/files/app.conf", map[string]string{"name": "app.conf"}, "contents", UploadFile},
		{"DeleteFile", http.MethodDelete, "/files/app.conf", map[string]string{"name": "app.conf"}, "", DeleteFile},
		{"CreateTeam", http.MethodPost, "/teams", nil, `{"name":"platform"}`, CreateTeam},
		{"RenameTeam", http.MethodPatch, "/teams/x", map[string]string{"team_id": uuid.NewString()}, `{"name":"renamed"}`, RenameTeam},
		{"DeleteTeam", http.MethodDelete, "/teams/x", map[string]string{"team_id": uuid.NewString()}, "", DeleteTeam},
		{"AddTeamMember", http.MethodPost, "/teams/x/members", map[string]string{"team_id": uuid.NewString()}, `{"user_id":"` + uuid.NewString() + `"}`, AddTeamMember},
		{"RemoveTeamMember", http.MethodDelete, "/teams/x/members/y", map[string]string{"team_id": uuid.NewString(), "user_id": uuid.NewString()}, "", RemoveTeamMember},
		{"UpdateMemberRole", http.MethodPatch, "/organisation/members/x", map[string]string{"user_id": uuid.NewString()}, `{"role":"admin"}`, UpdateMemberRole},
		{"RemoveMember", http.MethodDelete, "/organisation/members/x", map[string]string{"user_id": uuid.NewString()}, "", RemoveMember},
		{"CreateInvitation", http.MethodPost, "/invitations", nil, `{"email":"new@example.com"}`, CreateInvitation},
		{"ListInvitations", http.MethodGet, "/invitations", nil, "", ListInvitations},
		{"RevokeInvitation", http.MethodDelete, "/invitations/x", map[string]string{"invitation_id": uuid.NewString()}, "", RevokeInvitation},
	}
}

// call drives one route as the given user and returns what it wrote.
func (rt route) call(db *sql.DB, userId uuid.UUID) *httptest.ResponseRecorder {

	request := jsonRequestAs(userId, rt.method, rt.target, rt.body)
	if rt.vars != nil {
		request = withVars(request, rt.vars)
	}
	recorder := httptest.NewRecorder()

	rt.handler(db)(recorder, request)

	return recorder
}

// The authentication middleware validates a signature; it does not check that
// the user in the token still exists. A database reset, an ejected member, or a
// token minted against a different deployment all produce a well-formed claim
// for a row that is gone, and every handler has to answer that with 401 so the
// client re-authenticates instead of looping on 500s or - far worse - falling
// through to a query with uuid.Nil as the organisation.
//
// A handler added without the currentUser/requireManager preamble is exactly the
// bug this catches, which is why the table is the whole surface rather than a
// sample of it.
func TestEveryHandlerRefusesAnUnknownCaller(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_unauthenticated_test")

	for _, rt := range append(readRoutes(), managerRoutes()...) {
		t.Run(rt.name, func(t *testing.T) {

			recorder := rt.call(db, uuid.Nil)

			if recorder.Code != http.StatusUnauthorized {
				t.Errorf("status = %d, want 401 for a caller with no user row", recorder.Code)
			}
		})
	}
}

// The role gate is the second half: a member is authenticated, so every one of
// these handlers gets past currentUser and stops at the role check instead. 403
// rather than 401 matters to the console, which retries a 401 by re-logging in
// and would loop forever on a permission problem.
func TestManagerRoutesRefuseAPlainMember(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_member_gate_test")

	organisationId := newOrganisation(t, db, "acme")
	memberId := newUser(t, db, organisationId, "member@example.com", types.RoleMember)

	for _, rt := range managerRoutes() {
		t.Run(rt.name, func(t *testing.T) {

			recorder := rt.call(db, memberId)

			if recorder.Code != http.StatusForbidden {
				t.Errorf("status = %d, want 403 for a member calling a manager route", recorder.Code)
			}
		})
	}
}

// The mirror image: an admin is not an owner, but the manager gate has to let
// them through, or the role exists in name only. This is a positive check that
// requireManager reads IsOrgManager and not an equality against owner - the
// handlers are only asserted to get past the gate, not to succeed.
func TestManagerRoutesAdmitAnAdmin(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_admin_gate_test")

	organisationId := newOrganisation(t, db, "acme")
	adminId := newUser(t, db, organisationId, "admin@example.com", types.RoleAdmin)

	for _, rt := range managerRoutes() {
		t.Run(rt.name, func(t *testing.T) {

			recorder := rt.call(db, adminId)

			if recorder.Code == http.StatusForbidden || recorder.Code == http.StatusUnauthorized {
				t.Errorf("status = %d, want an admin to clear the manager gate", recorder.Code)
			}
		})
	}
}

// The single highest-value property in the package: a read is scoped to the
// caller's organisation, not to the id in the URL. Every one of these resources
// is addressed by an id a neighbouring tenant could learn - from a support
// thread, a shared screenshot, a copied link - and the scoping lives in SQL,
// one WHERE clause per query, where it is easy to drop.
//
// Not found rather than forbidden is the right answer: telling a stranger their
// guess named a real row is itself a disclosure.
func TestOrganisationScopedReadsRefuseAnotherTenantsRows(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_tenant_reads_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	orchestrationId, err := queries.CreateOrchestration(t.Context(), db, queries.CreateOrchestrationParams{OrganisationId: acme, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}
	reactorId, err := queries.CreateReactor(t.Context(), db, queries.CreateReactorParams{OrganisationId: acme, Name: "notify", Category: "task", Event: "failed", Action: "webhook"})
	if err != nil {
		t.Fatal(err)
	}
	scheduleId, err := queries.CreateSchedule(t.Context(), db, queries.CreateScheduleParams{OrganisationId: acme, Name: "nightly", Cron: "0 0 * * *", Kind: "orchestration"})
	if err != nil {
		t.Fatal(err)
	}
	teamId, err := queries.CreateTeam(t.Context(), db, acme, "platform")
	if err != nil {
		t.Fatal(err)
	}
	_, err = queries.PutFile(t.Context(), db, queries.PutFileParams{OrganisationId: acme, Name: "secret.conf", Hash: "hash", Size: 6, Content: []byte("secret")})
	if err != nil {
		t.Fatal(err)
	}
	if err := queries.PutGitSource(t.Context(), db, acme, "https://github.com/acme/config.git", "main"); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		rt   route
		want int
	}{
		{"orchestration", route{method: http.MethodGet, target: "/orchestrations/x", vars: map[string]string{"id": orchestrationId.String()}, handler: GetOrchestration}, http.StatusNotFound},
		{"reactor", route{method: http.MethodGet, target: "/reactors/x", vars: map[string]string{"id": reactorId.String()}, handler: GetReactor}, http.StatusNotFound},
		{"schedule", route{method: http.MethodGet, target: "/schedules/x", vars: map[string]string{"id": scheduleId.String()}, handler: GetSchedule}, http.StatusNotFound},
		{"team members", route{method: http.MethodGet, target: "/teams/x/members", vars: map[string]string{"team_id": teamId.String()}, handler: ListTeamMembers}, http.StatusNotFound},
		{"file", route{method: http.MethodGet, target: "/files/secret.conf", vars: map[string]string{"name": "secret.conf"}, handler: GetFile}, http.StatusNotFound},
		{"git source", route{method: http.MethodGet, target: "/git-source", handler: GetGitSource}, http.StatusNotFound},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			// The owner of the tenant that holds the row can read it, so a 404
			// below is scoping and not a broken fixture.
			if recorder := tc.rt.call(db, acmeOwner); recorder.Code != http.StatusOK {
				t.Fatalf("the owning tenant got %d for its own row: %q", recorder.Code, recorder.Body.String())
			}

			recorder := tc.rt.call(db, globexOwner)
			if recorder.Code != tc.want {
				t.Errorf("a neighbouring tenant got %d, want %d; body %q", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}
}

// The list side of the same property, and the place a dropped WHERE clause is
// least visible: a leak reads as a longer page rather than an error. The
// neighbouring tenant must see an empty list, and it must be [] rather than
// null - the console renders the array without checking, so a null is a crash
// in the browser rather than an empty table.
func TestOrganisationScopedListsAreEmptyForAnotherTenant(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_tenant_lists_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	if _, err := queries.CreateValue(t.Context(), db, queries.CreateValueParams{OrganisationId: acme, Name: "timezone", Data: map[string]string{"tz": "UTC"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateProfile(t.Context(), db, queries.CreateProfileParams{OrganisationId: acme, Name: "base", Document: "{}"}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateModule(t.Context(), db, queries.CreateModuleParams{OrganisationId: acme, Name: "nginx", Document: "{}"}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateSSHHost(t.Context(), db, queries.CreateSSHHostParams{OrganisationId: acme, Name: "db-1", Address: "10.0.0.1", User: "root", Port: 22}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateOrchestration(t.Context(), db, queries.CreateOrchestrationParams{OrganisationId: acme, Name: "rollout"}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateReactor(t.Context(), db, queries.CreateReactorParams{OrganisationId: acme, Name: "notify", Category: "task", Event: "failed", Action: "webhook"}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.CreateSchedule(t.Context(), db, queries.CreateScheduleParams{OrganisationId: acme, Name: "nightly", Cron: "0 0 * * *", Kind: "orchestration"}); err != nil {
		t.Fatal(err)
	}
	if _, err := queries.PutFile(t.Context(), db, queries.PutFileParams{OrganisationId: acme, Name: "app.conf", Hash: "hash", Size: 1, Content: []byte("x")}); err != nil {
		t.Fatal(err)
	}

	lists := []route{
		{name: "ListValues", method: http.MethodGet, target: "/values", handler: ListValues},
		{name: "ListProfiles", method: http.MethodGet, target: "/profiles", handler: ListProfiles},
		{name: "ListModules", method: http.MethodGet, target: "/modules", handler: ListModules},
		{name: "ListSSHHosts", method: http.MethodGet, target: "/ssh-hosts", handler: ListSSHHosts},
		{name: "ListOrchestrations", method: http.MethodGet, target: "/orchestrations", handler: ListOrchestrations},
		{name: "ListReactors", method: http.MethodGet, target: "/reactors", handler: ListReactors},
		{name: "ListSchedules", method: http.MethodGet, target: "/schedules", handler: ListSchedules},
		{name: "ListFiles", method: http.MethodGet, target: "/files", handler: ListFiles},
	}

	for _, rt := range lists {
		t.Run(rt.name, func(t *testing.T) {

			owned := rt.call(db, acmeOwner)
			if owned.Code != http.StatusOK {
				t.Fatalf("the owning tenant got %d: %q", owned.Code, owned.Body.String())
			}
			var mine []map[string]any
			decodeJSON(t, owned, &mine)
			if len(mine) != 1 {
				t.Fatalf("the owning tenant sees %d rows, want the one it created", len(mine))
			}

			foreign := rt.call(db, globexOwner)
			if foreign.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 with an empty list", foreign.Code)
			}
			var theirs []map[string]any
			decodeJSON(t, foreign, &theirs)
			if len(theirs) != 0 {
				t.Errorf("a neighbouring tenant sees %d rows: %q", len(theirs), foreign.Body.String())
			}
			if body := foreign.Body.String(); body != "[]\n" {
				t.Errorf("empty list encoded as %q, want []; a null crashes the console", body)
			}
		})
	}
}

// Writes are the other direction of the same boundary, and the consequence of a
// missing scope is worse: not a disclosure but an edit to somebody else's
// configuration. The response is not what is asserted here - the SQL is scoped,
// so these calls affect nothing and still answer 200 - what matters is that the
// neighbouring tenant's rows come back unchanged.
func TestOrganisationScopedWritesDoNotTouchAnotherTenant(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_tenant_writes_test")

	acme := newOrganisation(t, db, "acme")
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	teamId, err := queries.CreateTeam(t.Context(), db, acme, "platform")
	if err != nil {
		t.Fatal(err)
	}

	t.Run("rename", func(t *testing.T) {

		request := withVars(jsonRequestAs(globexOwner, http.MethodPatch, "/teams/x", `{"name":"stolen"}`), map[string]string{"team_id": teamId.String()})
		RenameTeam(db)(httptest.NewRecorder(), request)

		var name string
		if err := db.QueryRow(`SELECT name FROM teams WHERE id = $1`, teamId).Scan(&name); err != nil {
			t.Fatal(err)
		}
		if name != "platform" {
			t.Errorf("another tenant renamed the team to %q", name)
		}
	})

	t.Run("delete", func(t *testing.T) {

		request := withVars(jsonRequestAs(globexOwner, http.MethodDelete, "/teams/x", ""), map[string]string{"team_id": teamId.String()})
		DeleteTeam(db)(httptest.NewRecorder(), request)

		var remaining int
		if err := db.QueryRow(`SELECT COUNT(*) FROM teams WHERE id = $1`, teamId).Scan(&remaining); err != nil {
			t.Fatal(err)
		}
		if remaining != 1 {
			t.Error("another tenant deleted the team")
		}
	})

	t.Run("delete file", func(t *testing.T) {

		if _, err := queries.PutFile(t.Context(), db, queries.PutFileParams{OrganisationId: acme, Name: "app.conf", Hash: "hash", Size: 1, Content: []byte("x")}); err != nil {
			t.Fatal(err)
		}

		request := withVars(jsonRequestAs(globexOwner, http.MethodDelete, "/files/app.conf", ""), map[string]string{"name": "app.conf"})
		recorder := httptest.NewRecorder()
		DeleteFile(db)(recorder, request)

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404 for another tenant's artifact", recorder.Code)
		}
		var remaining int
		if err := db.QueryRow(`SELECT COUNT(*) FROM files WHERE organisation_id = $1 AND name = 'app.conf'`, acme).Scan(&remaining); err != nil {
			t.Fatal(err)
		}
		if remaining != 1 {
			t.Error("another tenant deleted the artifact")
		}
	})

	t.Run("upload does not overwrite", func(t *testing.T) {

		request := withVars(jsonRequestAs(globexOwner, http.MethodPut, "/files/app.conf", "overwritten"), map[string]string{"name": "app.conf"})
		recorder := httptest.NewRecorder()
		UploadFile(db)(recorder, request)

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want the upload to land in the caller's own tenant", recorder.Code)
		}

		artifact, err := queries.GetFileByName(t.Context(), db, acme, "app.conf")
		if err != nil {
			t.Fatal(err)
		}
		if string(artifact.Content) != "x" {
			t.Errorf("another tenant's artifact now reads %q", artifact.Content)
		}
	})
}
