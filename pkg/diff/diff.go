// Package diff renders line-level unified diffs, with no dependencies.
//
// There were two implementations before this: the agent's dry-run report
// (`internal/agent/diff.go`) trimmed the common prefix and suffix and emitted a
// single hunk, and `konfig fmt -diff` needed a real one and, being in another
// command's `package main`, could not reuse it. They disagreed about what a diff
// looks like - `@@ -1 +1 @@` against `@@ -1,3 +1,4 @@` - which is the kind of
// difference that reaches an operator as "why does this look different here".
//
// One differ, two presentations: Unified for a diff shown in place (a resource's
// dry-run report), UnifiedFile for one that has to name its file and be
// applicable as a patch (`konfig fmt -diff` output, which `git apply` accepts).
package diff

import (
	"fmt"
	"strings"
)

// Context is how many unchanged lines are shown around a change.
const Context = 3

// maxCells bounds the LCS table. Above it the diff degrades to "the whole file
// was replaced", which is still correct output, just less readable - and no
// hand-written config file comes near the bound.
const maxCells = 4_000_000

// Op is one line of a diff: Kind is ' ' (context), '-' or '+'.
type Op struct {
	Kind byte
	Text string
}

// Unified renders from -> to as unified-diff hunks with no file header, for a
// diff displayed next to the thing it describes. Returns "" when they match.
func Unified(from, to string) string {
	return render("", Lines(from), Lines(to))
}

// UnifiedFile renders from -> to as a unified diff headed with a/path and
// b/path, so the output is a patch. Returns "" when they match.
func UnifiedFile(path, from, to string) string {
	return render(path, Lines(from), Lines(to))
}

// Lines splits content into lines, dropping a single trailing newline so a file
// ending in "\n" does not show a spurious empty final line.
func Lines(content string) []string {
	if content == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(content, "\n"), "\n")
}

// render builds the hunks. path, when non-empty, adds the file header.
func render(path string, from, to []string) string {

	ops := Ops(from, to)

	// Running line numbers: before[i]/after[i] is the 1-based line op i occupies
	// in the from/to file (for a line the side does not have, the number of the
	// next line on that side).
	before := make([]int, len(ops)+1)
	after := make([]int, len(ops)+1)
	oldLine, newLine := 1, 1
	changes := 0
	for i, op := range ops {
		before[i], after[i] = oldLine, newLine
		if op.Kind != '+' {
			oldLine++
		}
		if op.Kind != '-' {
			newLine++
		}
		if op.Kind != ' ' {
			changes++
		}
	}
	before[len(ops)], after[len(ops)] = oldLine, newLine
	if changes == 0 {
		return ""
	}

	var out strings.Builder
	if path != "" {
		fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", path, path)
	}

	for start := 0; start < len(ops); {

		if ops[start].Kind == ' ' {
			start++
			continue
		}

		// Grow the hunk while the next change is close enough that the context
		// around both would overlap.
		last := start
		for next := start + 1; next < len(ops); next++ {
			if ops[next].Kind != ' ' {
				last = next
				continue
			}
			if next-last > 2*Context {
				break
			}
		}

		from := max(start-Context, 0)
		to := min(last+Context+1, len(ops))

		oldCount, newCount := 0, 0
		for _, op := range ops[from:to] {
			if op.Kind != '+' {
				oldCount++
			}
			if op.Kind != '-' {
				newCount++
			}
		}
		oldStart, newStart := before[from], after[from]
		if oldCount == 0 {
			oldStart--
		}
		if newCount == 0 {
			newStart--
		}

		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldStart, oldCount, newStart, newCount)
		for _, op := range ops[from:to] {
			out.WriteByte(op.Kind)
			out.WriteString(op.Text)
			out.WriteByte('\n')
		}

		start = to
	}

	return strings.TrimRight(out.String(), "\n")
}

// Ops aligns two line slices on their longest common subsequence and returns the
// edit script. Small inputs only (see maxCells), which a config file always is.
func Ops(from, to []string) []Op {

	replace := func() []Op {
		ops := make([]Op, 0, len(from)+len(to))
		for _, line := range from {
			ops = append(ops, Op{'-', line})
		}
		for _, line := range to {
			ops = append(ops, Op{'+', line})
		}
		return ops
	}

	if len(from)*len(to) > maxCells {
		return replace()
	}

	columns := len(to) + 1
	table := make([]int, (len(from)+1)*columns)
	for i := len(from) - 1; i >= 0; i-- {
		for j := len(to) - 1; j >= 0; j-- {
			switch {
			case from[i] == to[j]:
				table[i*columns+j] = table[(i+1)*columns+j+1] + 1
			case table[(i+1)*columns+j] >= table[i*columns+j+1]:
				table[i*columns+j] = table[(i+1)*columns+j]
			default:
				table[i*columns+j] = table[i*columns+j+1]
			}
		}
	}

	ops := []Op{}
	i, j := 0, 0
	for i < len(from) && j < len(to) {
		switch {
		case from[i] == to[j]:
			ops = append(ops, Op{' ', from[i]})
			i++
			j++
		case table[(i+1)*columns+j] >= table[i*columns+j+1]:
			ops = append(ops, Op{'-', from[i]})
			i++
		default:
			ops = append(ops, Op{'+', to[j]})
			j++
		}
	}
	for ; i < len(from); i++ {
		ops = append(ops, Op{'-', from[i]})
	}
	for ; j < len(to); j++ {
		ops = append(ops, Op{'+', to[j]})
	}
	return ops
}
