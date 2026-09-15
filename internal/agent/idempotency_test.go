package agent

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Converging is meant to be safe to repeat: applying a state that already holds
// reports nothing changed and does no work. A kind that reports `changed` when
// nothing moved makes "is my fleet converged?" unanswerable, and - worse - fires
// every `watch` and `on_changes` hanging off it, so a service restarts on every
// drift check forever.
//
// Seven of the sixteen kinds had no repeat-apply assertion at all, and they were
// disproportionately the ones that shell out. This is the table that covers the
// kinds a test process can converge for real, without root and without a package
// manager or an init system: those are exercised by their own unit tests against
// the decision functions, because installing a package in a test is not
// something this suite can do.
//
// Three passes rather than two. The first converges, the second proves the
// verdict, and the third catches a resource that alternates - a stamp written on
// one pass and removed on the next reads as idempotent across two.
func TestEveryConvergeableKindIsIdempotent(t *testing.T) {

	cases := map[string]func(dir string) types.DesiredState{

		"file": func(dir string) types.DesiredState {
			return types.DesiredState{Files: []types.File{
				{Name: "conf", Path: filepath.Join(dir, "app.conf"), Content: "a = 1\n", Mode: "0640"},
			}}
		},

		"file directory": func(dir string) types.DesiredState {
			return types.DesiredState{Files: []types.File{
				{Name: "tree", Path: filepath.Join(dir, "tree"), Ensure: "directory", Mode: "0750"},
			}}
		},

		"file symlink": func(dir string) types.DesiredState {
			target := filepath.Join(dir, "target")
			if err := os.WriteFile(target, []byte("x\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			return types.DesiredState{Files: []types.File{
				{Name: "link", Path: filepath.Join(dir, "link"), Ensure: "symlink", Content: target},
			}}
		},

		"file absent": func(dir string) types.DesiredState {
			path := filepath.Join(dir, "gone")
			if err := os.WriteFile(path, []byte("x\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			return types.DesiredState{Files: []types.File{
				{Name: "gone", Path: path, Ensure: "absent"},
			}}
		},

		"line_in_file": func(dir string) types.DesiredState {
			path := filepath.Join(dir, "sshd_config")
			if err := os.WriteFile(path, []byte("Port 22\nPermitRootLogin yes\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			return types.DesiredState{Lines: []types.LineInFile{
				{Name: "rootlogin", Path: path, Line: "PermitRootLogin no", Regexp: "^PermitRootLogin"},
			}}
		},

		"block_in_file": func(dir string) types.DesiredState {
			path := filepath.Join(dir, "hosts")
			if err := os.WriteFile(path, []byte("127.0.0.1 localhost\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			return types.DesiredState{Blocks: []types.BlockInFile{
				{Name: "fleet", Path: path, Block: "10.0.0.1 one\n10.0.0.2 two\n"},
			}}
		},

		// The escape hatch is only idempotent with a guard, which is its
		// documented contract - so the guarded form is what must hold.
		"command with a guard": func(dir string) types.DesiredState {
			stamp := filepath.Join(dir, "stamp")
			return types.DesiredState{Commands: []types.Command{
				{Name: "once", Run: "touch " + stamp, Requisites: types.Requisites{Creates: stamp}},
			}}
		},
	}

	for name, build := range cases {
		t.Run(name, func(t *testing.T) {

			desired := build(t.TempDir())

			first, err := runState(desired, false)
			if err != nil {
				t.Fatalf("first converge: %v", err)
			}
			if first.Failed > 0 {
				t.Fatalf("first converge failed: %s", first.Text)
			}

			for pass := 2; pass <= 3; pass++ {
				report, err := runState(desired, false)
				if err != nil {
					t.Fatalf("pass %d: %v", pass, err)
				}
				if report.Changed != 0 {
					t.Errorf("pass %d reported %d changed (%s); every watch and on_changes on this resource fires on every drift check",
						pass, report.Changed, report.Text)
				}
				if report.Failed != 0 {
					t.Errorf("pass %d reported %d failed: %s", pass, report.Failed, report.Text)
				}
				if report.Unchanged == 0 {
					t.Errorf("pass %d reported nothing unchanged, so the resource was not evaluated at all", pass)
				}
			}

			// A dry run over a converged host must preview clean, or `konfig
			// plan` cries wolf on every pull request.
			preview, err := runState(desired, true)
			if err != nil {
				t.Fatalf("dry run: %v", err)
			}
			if preview.Changed != 0 {
				t.Errorf("a dry run over a converged host reported %d changed (%s)", preview.Changed, preview.Text)
			}
		})
	}
}
