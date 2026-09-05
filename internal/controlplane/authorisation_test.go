package controlplane

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The four fleet-mutating routes needed only a valid session, so a `member` who
// could not upload a file-store artifact could still run a root command on every
// host in the organisation. These are the gates; the memory-mode case is the one
// that must stay open, since authentication is off there by design.
func TestRequireManagerOpenWithoutAuthentication(t *testing.T) {

	// No authDB: memory mode, no users, no roles, every route open.
	cp := NewControlplane(nil, nil)

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/run", nil)

	if !cp.auditor().RequireManager(recorder, request, types.AuditRunFunction, "fleet") {
		t.Error("requireManager should not gate anything when authentication is off")
	}
	if recorder.Code != http.StatusOK {
		t.Errorf("status = %d, want the handler left untouched", recorder.Code)
	}
}

// With authentication on and no resolvable user, the request is refused rather
// than admitted: a lookup that fails must not read as "not a manager, but carry
// on", and must not read as authorised either.
func TestRequireManagerRefusesAnUnknownCaller(t *testing.T) {

	cp := NewControlplane(nil, nil)
	// A handle to a database that is not there: GetUser cannot succeed, which is
	// the shape of a caller whose claim does not resolve to a user.
	database, err := sql.Open("pgx", "postgres://konfig:konfig@127.0.0.1:1/konfig?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	cp.authDB = database

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodDelete, "/agents/agent-1", nil)

	if cp.auditor().RequireManager(recorder, request, types.AuditAgentDelete, "agent-1") {
		t.Error("requireManager admitted a caller it could not resolve")
	}
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", recorder.Code)
	}
}

// The role model itself: manager is owner or admin, and member is not.
func TestRoleModel(t *testing.T) {

	cases := map[string]bool{
		types.RoleOwner:  true,
		types.RoleAdmin:  true,
		types.RoleMember: false,
		"":               false,
		"operator":       false, // an unknown role is not a manager
	}

	for role, want := range cases {
		if got := types.IsOrgManager(role); got != want {
			t.Errorf("IsOrgManager(%q) = %v, want %v", role, got, want)
		}
	}
}

// The role gate on the profile converge, which phase 11 missed. It pushes
// configuration to every online agent a profile matches, so it is a fleet-wide
// change - and a `member` could make it while being refused a file-store upload,
// which is the same inversion the other four routes had.
func TestProfileConvergeIsManagerOnly(t *testing.T) {

	cp := NewControlplane(nil, nil)
	// A database handle that cannot connect: the shape of a caller whose role
	// cannot be resolved, which must be refused rather than admitted.
	database, err := sql.Open("pgx", "postgres://konfig:konfig@127.0.0.1:1/konfig?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	cp.authDB = database

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/profiles/"+uuid.NewString()+"/converge", nil)

	if cp.auditor().RequireManager(recorder, request, types.AuditProfileConverge, "profile") {
		t.Error("a caller whose role could not be resolved was allowed to converge a profile")
	}
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", recorder.Code)
	}
}
