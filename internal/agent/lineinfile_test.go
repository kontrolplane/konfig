package agent

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestReconcileLine(t *testing.T) {

	cases := []struct {
		name    string
		current string
		line    types.LineInFile
		want    string
		changed bool
	}{
		{
			// The literal path is what every document written before regexp existed
			// relies on; if it drifts, those documents start rewriting files.
			name:    "literal append to empty file",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "present"},
			want:    "10.0.0.1 db\n",
			changed: true,
		},
		{
			name:    "literal is idempotent when present",
			current: "foo\n10.0.0.1 db\n",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "present"},
			want:    "foo\n10.0.0.1 db\n",
		},
		{
			name:    "literal appends below existing content",
			current: "foo\n",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "present"},
			want:    "foo\n10.0.0.1 db\n",
			changed: true,
		},
		{
			name:    "literal absent removes the line",
			current: "foo\n10.0.0.1 db\nbar\n",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "absent"},
			want:    "foo\nbar\n",
			changed: true,
		},
		{
			name:    "literal absent is idempotent when missing",
			current: "foo\n",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "absent"},
			want:    "foo\n",
		},
		{
			// The reason this field exists: appending PermitRootLogin no below an
			// existing yes leaves sshd honouring the yes, so the host permits root
			// login while konfig reports the declaration as applied.
			name:    "regexp replaces the directive in place",
			current: "Port 22\nPermitRootLogin yes\nX11Forwarding no\n",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^\s*#?\s*PermitRootLogin\b`, Ensure: "present"},
			want:    "Port 22\nPermitRootLogin no\nX11Forwarding no\n",
			changed: true,
		},
		{
			// A config that already carries the directive twice must end up with one
			// occurrence: leaving a second lets whichever end the reader honours win.
			name:    "regexp collapses duplicate directives",
			current: "PermitRootLogin yes\nPort 22\nPermitRootLogin without-password\n",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^PermitRootLogin\b`, Ensure: "present"},
			want:    "PermitRootLogin no\nPort 22\n",
			changed: true,
		},
		{
			// A converged file must report unchanged, or every drift check rewrites
			// sshd_config and any watch requisite restarts sshd on every tick.
			name:    "regexp is idempotent once converged",
			current: "Port 22\nPermitRootLogin no\n",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^PermitRootLogin\b`, Ensure: "present"},
			want:    "Port 22\nPermitRootLogin no\n",
		},
		{
			name:    "regexp inserts when nothing matches",
			current: "Port 22\n",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^PermitRootLogin\b`, Ensure: "present"},
			want:    "Port 22\nPermitRootLogin no\n",
			changed: true,
		},
		{
			// A pattern that does not match its own line would otherwise append a
			// fresh copy on every converge and grow the file without bound.
			name:    "regexp that cannot match its own line still converges",
			current: "PermitRootLogin no\n",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^NeverMatches$`, Ensure: "present"},
			want:    "PermitRootLogin no\n",
		},
		{
			name:    "regexp absent removes every match",
			current: "Port 22\nPermitRootLogin yes\nPermitRootLogin no\n",
			line:    types.LineInFile{Regexp: `^PermitRootLogin\b`, Ensure: "absent"},
			want:    "Port 22\n",
			changed: true,
		},
		{
			// Anchoring matters for files read section by section: a directive placed
			// after the wrong header belongs to the wrong Host/Match block and does
			// nothing (or applies to the wrong hosts).
			name:    "after anchors the insert below the header",
			current: "[unit]\nDescription=x\n[service]\nExecStart=/bin/x\n",
			line:    types.LineInFile{Line: "Restart=always", After: `^\[service\]$`, Ensure: "present"},
			want:    "[unit]\nDescription=x\n[service]\nRestart=always\nExecStart=/bin/x\n",
			changed: true,
		},
		{
			name:    "before anchors the insert above the match",
			current: "[unit]\n[service]\n",
			line:    types.LineInFile{Line: "# managed by konfig", Before: `^\[service\]$`, Ensure: "present"},
			want:    "[unit]\n# managed by konfig\n[service]\n",
			changed: true,
		},
		{
			// A file that has not grown its section header yet must still get the
			// line, rather than the resource quietly doing nothing.
			name:    "unmatched anchor falls back to appending",
			current: "[unit]\n",
			line:    types.LineInFile{Line: "Restart=always", After: `^\[service\]$`, Ensure: "present"},
			want:    "[unit]\nRestart=always\n",
			changed: true,
		},
		{
			// A file whose last line has no newline must not be reported changed
			// forever just because konfig normalises the ending.
			name:    "missing trailing newline is not a change",
			current: "PermitRootLogin no",
			line:    types.LineInFile{Line: "PermitRootLogin no", Regexp: `^PermitRootLogin\b`, Ensure: "present"},
			want:    "PermitRootLogin no",
		},
		{
			name:    "absent leaves an empty file when the only line goes",
			current: "10.0.0.1 db\n",
			line:    types.LineInFile{Line: "10.0.0.1 db", Ensure: "absent"},
			want:    "",
			changed: true,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, changed, err := reconcileLine(testCase.current, testCase.line)
			if err != nil {
				t.Fatalf("reconcileLine: %v", err)
			}
			if changed != testCase.changed {
				t.Errorf("changed = %v, want %v", changed, testCase.changed)
			}
			if got != testCase.want {
				t.Errorf("content =\n %q\nwant %q", got, testCase.want)
			}
		})
	}
}

// A malformed pattern must fail the resource so the operator sees it in the
// report; panicking would take the whole agent down and skip every remaining
// resource in the converge.
func TestReconcileLineRejectsInvalidPatterns(t *testing.T) {

	cases := map[string]types.LineInFile{
		"invalid regexp": {Name: "bad", Line: "x", Regexp: "([", Ensure: "present"},
		"invalid after":  {Name: "bad", Line: "x", After: "([", Ensure: "present"},
		"invalid before": {Name: "bad", Line: "x", Before: "([", Ensure: "present"},
	}

	for name, line := range cases {
		t.Run(name, func(t *testing.T) {
			if _, _, err := reconcileLine("Port 22\n", line); err == nil {
				t.Error("reconcileLine succeeded, want an error")
			}
			if _, _, err := applyLineInFileResource(line, false); err == nil {
				t.Error("applyLineInFileResource succeeded, want an error")
			}
		})
	}
}

func TestApplyLineInFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "nested", "hosts")
	line := types.LineInFile{Name: "db", Path: path, Line: "10.0.0.1 db", Ensure: "present"}

	changed, _, err := applyLineInFileResource(line, false)
	if err != nil || !changed {
		t.Fatalf("apply: changed=%v err=%v", changed, err)
	}

	content, _ := os.ReadFile(path)
	if string(content) != "10.0.0.1 db\n" {
		t.Errorf("content = %q", content)
	}

	changed, _, err = applyLineInFileResource(line, false)
	if err != nil || changed {
		t.Errorf("second apply: changed=%v err=%v, want idempotent", changed, err)
	}
}

// The end-to-end shape of the sshd case: the file on disk must come out with the
// declared value and no second directive, and the next converge must be quiet.
func TestApplyLineInFileReplacesDirective(t *testing.T) {

	path := filepath.Join(t.TempDir(), "sshd_config")
	if err := os.WriteFile(path, []byte("Port 22\nPermitRootLogin yes\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	line := types.LineInFile{
		Name:   "permit_root_login",
		Path:   path,
		Line:   "PermitRootLogin no",
		Regexp: `^\s*#?\s*PermitRootLogin\b`,
		Ensure: "present",
	}

	changed, _, err := applyLineInFileResource(line, false)
	if err != nil || !changed {
		t.Fatalf("apply: changed=%v err=%v", changed, err)
	}

	content, _ := os.ReadFile(path)
	if string(content) != "Port 22\nPermitRootLogin no\n" {
		t.Fatalf("content = %q, want the directive replaced in place", content)
	}

	changed, _, err = applyLineInFileResource(line, false)
	if err != nil || changed {
		t.Errorf("second apply: changed=%v err=%v, want idempotent", changed, err)
	}
}

// A dry run must not touch the file: an operator previewing a change to
// sshd_config on a fleet cannot have the preview itself apply it.
func TestApplyLineInFileTestModeDoesNotWrite(t *testing.T) {

	path := filepath.Join(t.TempDir(), "sshd_config")
	if err := os.WriteFile(path, []byte("PermitRootLogin yes\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	line := types.LineInFile{Name: "prl", Path: path, Line: "PermitRootLogin no", Regexp: `^PermitRootLogin\b`, Ensure: "present"}

	changed, message, err := applyLineInFileResource(line, true)
	if err != nil || !changed || message != "would change" {
		t.Fatalf("test apply: changed=%v message=%q err=%v", changed, message, err)
	}
	if content, _ := os.ReadFile(path); string(content) != "PermitRootLogin yes\n" {
		t.Errorf("dry run wrote the file: %q", content)
	}
}
