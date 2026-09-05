package agent

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestReconcileBlockInsertAndIdempotent inserts the block, then re-runs on the
// produced content, which must not change it.
func TestReconcileBlockInsertAndIdempotent(t *testing.T) {

	block := types.BlockInFile{Name: "sshd", Path: "/x", Block: "PermitRootLogin no", Ensure: "present"}

	got, changed := reconcileBlock("existing\n", block)
	if !changed {
		t.Fatal("insert: changed=false, want true")
	}
	want := "existing\n# BEGIN konfig sshd\nPermitRootLogin no\n# END konfig sshd\n"
	if got != want {
		t.Fatalf("insert:\n got %q\nwant %q", got, want)
	}

	_, changed = reconcileBlock(got, block)
	if changed {
		t.Error("second reconcile: changed=true, want false (idempotent)")
	}
}

// TestReconcileBlockInPlaceUpdate checks the block is replaced in place, so the
// surrounding lines keep their order.
func TestReconcileBlockInPlaceUpdate(t *testing.T) {

	current := "a\n# BEGIN konfig m\nold\n# END konfig m\nb\n"
	block := types.BlockInFile{Name: "m", Path: "/x", Block: "new", Ensure: "present"}

	got, changed := reconcileBlock(current, block)
	if !changed {
		t.Fatal("update: changed=false, want true")
	}
	want := "a\n# BEGIN konfig m\nnew\n# END konfig m\nb\n"
	if got != want {
		t.Fatalf("update:\n got %q\nwant %q", got, want)
	}
	if !strings.Contains(got, "\nb\n") {
		t.Error("trailing content lost after in-place update")
	}
}

// TestReconcileBlockAbsent removes the block, and is idempotent when it is
// already gone.
func TestReconcileBlockAbsent(t *testing.T) {

	current := "a\n# BEGIN konfig m\nx\n# END konfig m\nb\n"
	block := types.BlockInFile{Name: "m", Path: "/x", Block: "x", Ensure: "absent"}

	got, changed := reconcileBlock(current, block)
	if !changed {
		t.Fatal("absent: changed=false, want true")
	}
	if strings.Contains(got, "BEGIN konfig m") {
		t.Errorf("block not removed: %q", got)
	}

	_, changed = reconcileBlock("a\nb\n", block)
	if changed {
		t.Error("absent when missing: changed=true, want false")
	}
}
