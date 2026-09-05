package diff

import (
	"strings"
	"testing"
)

// The cases the agent's dry-run differ carried before the two were merged: what
// `konfig test` prints under a file that would change.
// The unchanged surrounding lines appear as context rather than as +/- lines,
// and a large identical prefix must not flood the diff with context. No
// filename appears: a dry-run diff is shown beside the resource that owns it,
// so naming the file would be naming it twice.
func TestUnified(t *testing.T) {

	t.Run("identical is empty", func(t *testing.T) {
		if got := Unified("a\nb\n", "a\nb\n"); got != "" {
			t.Errorf("expected empty diff, got %q", got)
		}
	})

	t.Run("changed middle line", func(t *testing.T) {
		got := Unified("line1\nline2\nline3\n", "line1\nCHANGED\nline3\n")
		if !strings.Contains(got, "-line2") || !strings.Contains(got, "+CHANGED") {
			t.Errorf("diff missing the change:\n%s", got)
		}
		if strings.Contains(got, "-line1") || strings.Contains(got, "+line1") {
			t.Errorf("common lines should be context, not changes:\n%s", got)
		}
		if !strings.HasPrefix(got, "@@ ") {
			t.Errorf("diff should start with a hunk header:\n%s", got)
		}
	})

	t.Run("new file", func(t *testing.T) {
		got := Unified("", "hello\nworld\n")
		if !strings.Contains(got, "+hello") || !strings.Contains(got, "+world") {
			t.Errorf("new-file diff should add every line:\n%s", got)
		}
	})

	t.Run("context is bounded", func(t *testing.T) {
		same := strings.Repeat("same\n", 50)
		got := Unified(same+"old\n", same+"new\n")
		if strings.Count(got, "same") > Context {
			t.Errorf("context should be bounded to %d lines:\n%s", Context, got)
		}
	})

	t.Run("no file header", func(t *testing.T) {
		if got := Unified("a\n", "b\n"); strings.Contains(got, "--- a/") {
			t.Errorf("Unified should not carry a file header:\n%s", got)
		}
	})
}

// And the cases konfig fmt -diff carried: output git apply accepts.
func TestUnifiedFile(t *testing.T) {

	t.Run("identical is empty", func(t *testing.T) {
		if got := UnifiedFile("a.hcl", "same\n", "same\n"); got != "" {
			t.Errorf("identical input produced a diff: %q", got)
		}
	})

	t.Run("carries the file header", func(t *testing.T) {
		got := UnifiedFile("a.hcl", "a\n", "b\n")
		if !strings.HasPrefix(got, "--- a/a.hcl\n+++ b/a.hcl\n") {
			t.Errorf("missing the a/ b/ header:\n%s", got)
		}
	})

	t.Run("separate hunks stay separate", func(t *testing.T) {
		var before, after strings.Builder
		for i := range 30 {
			switch i {
			case 2:
				before.WriteString("  a   = 1\n")
				after.WriteString("  a = 1\n")
			case 25:
				before.WriteString("  b   = 2\n")
				after.WriteString("  b = 2\n")
			default:
				before.WriteString("  line\n")
				after.WriteString("  line\n")
			}
		}

		got := UnifiedFile("a.hcl", before.String(), after.String())
		if hunks := strings.Count(got, "@@ -"); hunks != 2 {
			t.Errorf("got %d hunks, want 2:\n%s", hunks, got)
		}
	})
}

// The differ is line-aligned rather than prefix/suffix-trimmed, which is what
// the agent's implementation was: an insertion in the middle used to report
// every following line as changed, because the two sides stopped matching there.
func TestInsertionDoesNotRewriteTheRest(t *testing.T) {

	got := Unified("a\nb\nc\n", "a\nINSERTED\nb\nc\n")

	if removed := strings.Count(got, "\n-") + strings.Count(got, "-a"); removed > 0 && strings.Contains(got, "-b") {
		t.Errorf("an insertion reported following lines as removed:\n%s", got)
	}
	if !strings.Contains(got, "+INSERTED") {
		t.Errorf("the inserted line is missing:\n%s", got)
	}
}

func TestLines(t *testing.T) {
	cases := map[string]int{"": 0, "a\n": 1, "a\nb\n": 2, "a\nb": 2, "\n": 1}
	for content, want := range cases {
		if got := len(Lines(content)); got != want {
			t.Errorf("Lines(%q) = %d lines, want %d", content, got, want)
		}
	}
}
