package diff

import (
	"regexp"
	"slices"
	"strconv"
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

// The property that makes an edit script an edit script: replaying it must
// reproduce both sides. Everything else here - hunks, context, headers - is
// presentation over Ops, so an Ops that loses a line loses it everywhere, and
// loses it in the one output an operator is asked to trust before applying it.
//
// The inputs are chosen for the shapes an LCS walk gets wrong: a repeated line
// (which is where a greedy match takes the wrong occurrence), a move, a total
// replacement, and the empty sides.
func TestOpsReplayToBothSides(t *testing.T) {

	cases := []struct {
		name string
		from string
		to   string
	}{
		{"identical", "a\nb\nc", "a\nb\nc"},
		{"insertion in the middle", "a\nb\nc", "a\nX\nb\nc"},
		{"deletion in the middle", "a\nb\nc", "a\nc"},
		{"change at the head", "a\nb\nc", "X\nb\nc"},
		{"change at the tail", "a\nb\nc", "a\nb\nX"},
		{"total replacement", "a\nb\nc", "x\ny\nz"},
		{"from nothing", "", "a\nb"},
		{"to nothing", "a\nb", ""},
		{"both empty", "", ""},
		{"repeated lines", "x\nx\nx\ny", "x\nx\ny"},
		{"a moved line", "a\nb\nc\nd", "b\nc\nd\na"},
		{"only whitespace changed", "  a = 1\n", "a = 1\n"},
		{"a trailing blank line appears", "a\n", "a\n\n"},
		{"interleaved", "a\n1\nb\n2\nc", "a\nb\nc"},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			from, to := Lines(testCase.from), Lines(testCase.to)
			ops := Ops(from, to)

			var left, right []string
			for _, op := range ops {
				switch op.Kind {
				case ' ':
					left = append(left, op.Text)
					right = append(right, op.Text)
				case '-':
					left = append(left, op.Text)
				case '+':
					right = append(right, op.Text)
				default:
					t.Fatalf("unknown op kind %q", op.Kind)
				}
			}

			if strings.Join(left, "\n") != strings.Join(from, "\n") {
				t.Errorf("the context and removals do not replay the from side:\ngot  %q\nwant %q",
					left, from)
			}
			if strings.Join(right, "\n") != strings.Join(to, "\n") {
				t.Errorf("the context and additions do not replay the to side:\ngot  %q\nwant %q",
					right, to)
			}
		})
	}
}

// Identical input produces no edit at all, not a no-op edit. A differ that
// reported every line as removed-and-added would still replay correctly, so the
// property above cannot catch it - and it is the difference between "unchanged"
// and a converge report claiming a file was rewritten.
func TestIdenticalInputProducesOnlyContext(t *testing.T) {

	ops := Ops(Lines("a\nb\nc\n"), Lines("a\nb\nc\n"))

	if len(ops) != 3 {
		t.Fatalf("got %d ops for three identical lines", len(ops))
	}
	for _, op := range ops {
		if op.Kind != ' ' {
			t.Errorf("an identical line came out as %q%s", op.Kind, op.Text)
		}
	}
}

// The differ has to be a function: the same two inputs must produce the same
// output every time, or a converge report changes between runs that changed
// nothing and a `konfig fmt -diff` patch is not reviewable. Map iteration order
// is the usual way this is lost.
func TestDiffIsDeterministic(t *testing.T) {

	from := "alpha\nbravo\ncharlie\ndelta\necho\n"
	to := "alpha\nbravo\nCHARLIE\ndelta\nfoxtrot\n"

	first := UnifiedFile("a.hcl", from, to)
	for range 20 {
		if got := UnifiedFile("a.hcl", from, to); got != first {
			t.Fatalf("the same input produced two diffs:\n%s\n---\n%s", first, got)
		}
	}
}

// A hunk header is a claim about the lines under it, and `git apply` checks that
// claim: a count that disagrees with the body is a patch that is rejected, which
// is the whole reason `konfig fmt -diff` renders headers at all. The arithmetic
// is done by hand in render, so it is checked by hand here - counting the lines
// each hunk actually carries and comparing.
func TestHunkHeadersDescribeTheirHunks(t *testing.T) {

	var from, to strings.Builder
	for i := range 40 {
		switch i {
		case 3:
			from.WriteString("old-three\n")
			to.WriteString("new-three\n")
		case 4:
			from.WriteString("dropped\n")
		case 20:
			from.WriteString("line\n")
			to.WriteString("line\n")
			to.WriteString("inserted\n")
		default:
			from.WriteString("line\n")
			to.WriteString("line\n")
		}
	}

	diff := UnifiedFile("config.hcl", from.String(), to.String())
	header := regexp.MustCompile(`^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$`)

	hunks := 0
	var oldCount, newCount int
	var claimedOld, claimedNew int

	check := func() {
		if hunks == 0 {
			return
		}
		if oldCount != claimedOld || newCount != claimedNew {
			t.Errorf("hunk %d claims -%d +%d and carries -%d +%d:\n%s",
				hunks, claimedOld, claimedNew, oldCount, newCount, diff)
		}
	}

	for _, line := range strings.Split(diff, "\n") {
		if match := header.FindStringSubmatch(line); match != nil {
			check()
			hunks++
			oldCount, newCount = 0, 0
			claimedOld, _ = strconv.Atoi(match[2])
			claimedNew, _ = strconv.Atoi(match[4])

			if start, _ := strconv.Atoi(match[1]); start < 1 && claimedOld > 0 {
				t.Errorf("hunk %d starts at old line %d, and files start at 1", hunks, start)
			}
			continue
		}
		if strings.HasPrefix(line, "---") || strings.HasPrefix(line, "+++") {
			continue
		}
		switch {
		case strings.HasPrefix(line, "-"):
			oldCount++
		case strings.HasPrefix(line, "+"):
			newCount++
		default:
			oldCount++
			newCount++
		}
	}
	check()

	if hunks != 2 {
		t.Errorf("got %d hunks, want 2 (the changes are 17 lines apart, well past 2x%d context)",
			hunks, Context)
	}
}

// Above the LCS bound the differ degrades to "the whole file was replaced". That
// is still correct output, just less readable, and it is the deliberate
// alternative to allocating a table that scales with the product of the two
// sides. No config file comes near the bound, but a file store artifact or a
// generated blob can, and quadratic memory on it would take the controlplane
// down rather than render badly.
func TestOversizedInputDegradesToAReplacement(t *testing.T) {

	// just past maxCells, so the table would be allocated one step earlier.
	lines := make([]string, 2001)
	for i := range lines {
		lines[i] = "identical"
	}

	ops := Ops(lines, lines)

	if len(ops) != len(lines)*2 {
		t.Fatalf("got %d ops, want %d: an input past the bound should be reported as a whole-file "+
			"replacement rather than aligned", len(ops), len(lines)*2)
	}
	for _, op := range ops {
		if op.Kind == ' ' {
			t.Fatal("an input past the bound was aligned after all; the bound is not being applied")
		}
	}
}

// Lines drops one trailing newline and only one, because a file ending in "\n"
// is the ordinary case and rendering a spurious empty final line would show a
// change in every diff of every file. A second newline is a real blank line and
// has to survive.
func TestLinesTrailingNewlines(t *testing.T) {

	cases := []struct {
		content string
		want    []string
	}{
		{"", nil},
		{"a", []string{"a"}},
		{"a\n", []string{"a"}},
		{"a\n\n", []string{"a", ""}},
		{"\n", []string{""}},
		{"a\nb", []string{"a", "b"}},
		{"\na", []string{"", "a"}},
	}

	for _, testCase := range cases {
		got := Lines(testCase.content)
		if !slices.Equal(got, testCase.want) {
			t.Errorf("Lines(%q) = %q, want %q", testCase.content, got, testCase.want)
		}
	}
}

// A file that gained a trailing newline and nothing else must not read as a
// change: Lines strips it, so the two sides are the same lines. This is the
// pair to the case above - trimming is what makes a converge idempotent when an
// editor adds the final newline, and not trimming twice is what keeps a real
// blank line visible.
func TestATrailingNewlineIsNotAChange(t *testing.T) {

	if got := Unified("a\nb", "a\nb\n"); got != "" {
		t.Errorf("gaining a trailing newline rendered as a change:\n%s", got)
	}
	if got := Unified("a\nb\n", "a\nb\n\n"); got == "" {
		t.Error("gaining a real blank line rendered as no change")
	}
}
