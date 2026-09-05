package agent

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestReconcileCrontab walks one managed entry through its whole life: added to
// an empty crontab, idempotent on a second pass, updated in place when the
// schedule changes without duplicating itself, preserving other entries
// throughout, and removed when declared absent.
func TestReconcileCrontab(t *testing.T) {

	present := types.Cron{Name: "backup", Schedule: "0 3 * * *", Command: "/opt/backup.sh", Ensure: "present"}

	got := reconcileCrontab("", present)
	want := "# konfig:backup\n0 3 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("add:\n got %q\nwant %q", got, want)
	}

	if reconcileCrontab(got, present) != got {
		t.Error("second reconcile changed the crontab, want idempotent")
	}

	changed := types.Cron{Name: "backup", Schedule: "0 4 * * *", Command: "/opt/backup.sh", Ensure: "present"}
	got = reconcileCrontab(got, changed)
	want = "# konfig:backup\n0 4 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("update:\n got %q\nwant %q", got, want)
	}

	got = reconcileCrontab("# other\n@reboot /opt/other.sh\n", present)
	want = "# other\n@reboot /opt/other.sh\n# konfig:backup\n0 3 * * * /opt/backup.sh\n"
	if got != want {
		t.Fatalf("preserve:\n got %q\nwant %q", got, want)
	}

	absent := types.Cron{Name: "backup", Ensure: "absent"}
	got = reconcileCrontab("# konfig:backup\n0 3 * * * /opt/backup.sh\n", absent)
	if got != "" {
		t.Errorf("remove: got %q, want empty", got)
	}
}

// TestInterpretCrontabList separates the three ways reading a crontab can end.
//
// cron exits non-zero for a user who simply has no crontab yet, and that has to
// stay a normal empty read or the first cron resource on a fresh host would
// fail instead of installing its entry. The bug this guards is that a denied
// spool read used to look identical to "no crontab", and the write that
// followed replaced the user's whole crontab with konfig's single entry,
// deleting every unmanaged job on the host. No crontab binary at all, as in a
// container image without cron, must fail loudly rather than silently converge
// as unchanged.
func TestInterpretCrontabList(t *testing.T) {

	cases := []struct {
		name    string
		stdout  string
		stderr  string
		err     error
		want    string
		wantErr bool
	}{
		{
			name:   "an existing crontab is returned verbatim",
			stdout: "# konfig:backup\n0 3 * * * /opt/backup.sh\n",
			want:   "# konfig:backup\n0 3 * * * /opt/backup.sh\n",
		},
		{
			name:   "no crontab yet is an empty read, not a failure",
			stderr: "no crontab for deploy\n",
			err:    errors.New("exit status 1"),
			want:   "",
		},
		{
			name:   "macOS phrasing of the same message",
			stderr: "crontab: no crontab for levi\n",
			err:    errors.New("exit status 1"),
			want:   "",
		},
		{
			name:    "a permission failure is an error",
			stderr:  "crontab: you (konfig) are not allowed to use this program\n",
			err:     errors.New("exit status 1"),
			wantErr: true,
		},
		{
			name:    "an unreadable spool is an error",
			stderr:  "/var/spool/cron/crontabs/deploy: Permission denied\n",
			err:     errors.New("exit status 1"),
			wantErr: true,
		},
		{
			name:    "a missing crontab binary is an error",
			err:     errors.New(`exec: "crontab": executable file not found in $PATH`),
			wantErr: true,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := interpretCrontabList(testCase.stdout, testCase.stderr, testCase.err)
			if testCase.wantErr {
				if err == nil {
					t.Fatal("interpretCrontabList succeeded, want an error")
				}
				return
			}
			if err != nil {
				t.Fatalf("interpretCrontabList: %v", err)
			}
			if got != testCase.want {
				t.Errorf("crontab = %q, want %q", got, testCase.want)
			}
		})
	}
}

// The whole point of the fix: when the read fails, konfig must not go on to
// install a crontab assembled from an empty one. A stub crontab on PATH records
// every invocation, so the test can prove no write was attempted.
func TestApplyCronDoesNotWriteAfterAFailedRead(t *testing.T) {

	dir := t.TempDir()
	log := filepath.Join(dir, "invocations")

	stub := "#!/bin/sh\necho \"$@\" >> " + log + "\n" +
		"echo '/var/spool/cron/crontabs/deploy: Permission denied' >&2\nexit 1\n"
	if err := os.WriteFile(filepath.Join(dir, "crontab"), []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	cron := types.Cron{Name: "backup", Ensure: "present", Schedule: "0 3 * * *", Command: "/opt/backup.sh"}

	changed, _, err := applyCronResource(cron, false)
	if err == nil {
		t.Fatal("applyCronResource succeeded on an unreadable crontab, want a failed resource")
	}
	if changed {
		t.Error("applyCronResource reported changed on a failed read")
	}

	recorded, _ := os.ReadFile(log)
	if strings.TrimSpace(string(recorded)) != "-l" {
		t.Errorf("crontab invocations = %q, want the read only (no install)", recorded)
	}
}
