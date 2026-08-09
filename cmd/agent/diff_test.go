package main

import (
	"strings"
	"testing"
)

func TestUnifiedDiff(t *testing.T) {

	t.Run("identical is empty", func(t *testing.T) {
		if got := unifiedDiff("a\nb\n", "a\nb\n"); got != "" {
			t.Errorf("expected empty diff, got %q", got)
		}
	})

	t.Run("changed middle line", func(t *testing.T) {
		current := "line1\nline2\nline3\n"
		desired := "line1\nCHANGED\nline3\n"
		diff := unifiedDiff(current, desired)
		if !strings.Contains(diff, "-line2") || !strings.Contains(diff, "+CHANGED") {
			t.Errorf("diff missing the change:\n%s", diff)
		}
		// The unchanged surrounding lines appear as context, not as +/- lines.
		if strings.Contains(diff, "-line1") || strings.Contains(diff, "+line1") {
			t.Errorf("common lines should be context, not changes:\n%s", diff)
		}
		if !strings.HasPrefix(diff, "@@ ") {
			t.Errorf("diff should start with a hunk header:\n%s", diff)
		}
	})

	t.Run("new file", func(t *testing.T) {
		diff := unifiedDiff("", "hello\nworld\n")
		if !strings.Contains(diff, "+hello") || !strings.Contains(diff, "+world") {
			t.Errorf("new-file diff should add every line:\n%s", diff)
		}
	})

	t.Run("context is bounded", func(t *testing.T) {
		// A large identical prefix must not flood the diff with context.
		var lines []string
		for i := 0; i < 50; i++ {
			lines = append(lines, "same")
		}
		current := strings.Join(lines, "\n") + "\nold\n"
		desired := strings.Join(lines, "\n") + "\nnew\n"
		diff := unifiedDiff(current, desired)
		if strings.Count(diff, "same") > diffContextLines {
			t.Errorf("context should be bounded to %d lines:\n%s", diffContextLines, diff)
		}
	})
}
