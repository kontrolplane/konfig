package controlplane

import (
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// Recording itself is internal/controlplane/audit's job and is tested there.
// What is tested here is that the controlplane reaches for it on the one path
// where a silent failure would matter most.

// A secret that will not open leaves the marker on the host: fail-closed, and
// until now visible only in a log line. The key and the reason are recorded; the
// marker is not, since a file:// path is a filesystem layout.
//
// env:// with no allow-list configured: refused, so the marker stays. The
// value key, never the value or the marker.
func TestRevealFailureIsAudited(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.EnableAuthentication(db, variables.ServerServiceConfiguration{})

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('audit-reveal') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	agent := &types.Agent{Id: "web-01", OrganisationId: org}
	merged := map[string]string{"db_password": "env://APP_DB_PASSWORD"}
	cp.secrets.Reveal(t.Context(), agent, merged)

	if merged["db_password"] != "env://APP_DB_PASSWORD" {
		t.Errorf("an unresolvable secret must be left as its marker, got %q", merged["db_password"])
	}

	entries, err := queries.ListAudit(t.Context(), db, queries.ListAuditParams{OrganisationId: org, Action: types.AuditSecretsReveal})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("got %d reveal entries, want 1", len(entries))
	}
	if entries[0].Outcome != types.AuditFailure {
		t.Errorf("outcome = %q, want failure", entries[0].Outcome)
	}
	if entries[0].Target != "web-01" {
		t.Errorf("target = %q, want the agent", entries[0].Target)
	}
	if detail, _ := entries[0].Detail["value_key"].(string); detail != "db_password" {
		t.Errorf("detail = %v, want the value key", entries[0].Detail)
	}
}
