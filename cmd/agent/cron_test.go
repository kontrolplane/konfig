package main

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestReconcileCrontab(t *testing.T) {

	present := types.Cron{Name: "backup", Schedule: "0 3 * * *", Command: "/opt/backup.sh", Ensure: "present"}

	// Added to an empty crontab.
	got := reconcileCrontab("", present)
	want := "# konfig:backup\n0 3 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("add:\n got %q\nwant %q", got, want)
	}

	// Idempotent.
	if reconcileCrontab(got, present) != got {
		t.Error("second reconcile changed the crontab, want idempotent")
	}

	// Updated in place (schedule changed) without duplicating the entry.
	changed := types.Cron{Name: "backup", Schedule: "0 4 * * *", Command: "/opt/backup.sh", Ensure: "present"}
	got = reconcileCrontab(got, changed)
	want = "# konfig:backup\n0 4 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("update:\n got %q\nwant %q", got, want)
	}

	// Other entries are preserved.
	got = reconcileCrontab("# other\n@reboot /opt/other.sh\n", present)
	want = "# other\n@reboot /opt/other.sh\n# konfig:backup\n0 3 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("preserve:\n got %q\nwant %q", got, want)
	}

	// Removed when absent.
	absent := types.Cron{Name: "backup", Ensure: "absent"}
	got = reconcileCrontab("# konfig:backup\n0 3 * * * /opt/backup.sh\n", absent)
	if got != "" {
		t.Errorf("remove: got %q, want empty", got)
	}
}
