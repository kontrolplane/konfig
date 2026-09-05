package controlplane

import (
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/internal/storage"
)

func TestOrgToken(t *testing.T) {

	if got := orgToken(uuid.Nil); got != "" {
		t.Errorf("orgToken(nil) = %q, want empty", got)
	}

	id := uuid.New()
	if got := orgToken(id); got != id.String() {
		t.Errorf("orgToken(%v) = %q, want %q", id, got, id.String())
	}
}

// emitEvent must be a no-op rather than a nil-pointer panic when the
// controlplane has no message bus, as it does in unit tests.
func TestEmitEventNilBusIsSafe(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)
	cp.emitEvent("agent", "online", "agent-1", uuid.New(), map[string]interface{}{"status": "ok"})
}
