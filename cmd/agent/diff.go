package main

import (
	"fmt"
	"strings"
)

// diffContextLines is how many unchanged lines to show around a change.
const diffContextLines = 3

// unifiedDiff renders a line-level diff of current -> desired in a unified-diff
// style, for the dry-run report. It trims the common leading and trailing lines
// and shows the differing middle bracketed by a few context lines, which is
// enough to read a config change without a full Myers implementation (no deps).
// It returns "" when the two are identical.
func unifiedDiff(current, desired string) string {

	if current == desired {
		return ""
	}

	from := splitLines(current)
	to := splitLines(desired)

	// Common prefix and suffix; the middle is what changed.
	prefix := 0
	for prefix < len(from) && prefix < len(to) && from[prefix] == to[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(from)-prefix && suffix < len(to)-prefix &&
		from[len(from)-1-suffix] == to[len(to)-1-suffix] {
		suffix++
	}

	context := prefix
	if context > diffContextLines {
		context = diffContextLines
	}
	trailing := suffix
	if trailing > diffContextLines {
		trailing = diffContextLines
	}

	var builder strings.Builder
	// A hunk header locating the change by 1-based line number in each side.
	fmt.Fprintf(&builder, "@@ -%d +%d @@\n", prefix-context+1, prefix-context+1)

	for _, line := range from[prefix-context : prefix] {
		fmt.Fprintf(&builder, " %s\n", line)
	}
	for _, line := range from[prefix : len(from)-suffix] {
		fmt.Fprintf(&builder, "-%s\n", line)
	}
	for _, line := range to[prefix : len(to)-suffix] {
		fmt.Fprintf(&builder, "+%s\n", line)
	}
	for _, line := range from[len(from)-suffix : len(from)-suffix+trailing] {
		fmt.Fprintf(&builder, " %s\n", line)
	}

	return strings.TrimRight(builder.String(), "\n")
}

// splitLines splits content into lines, dropping a single trailing newline so a
// file ending in "\n" does not show a spurious empty final line.
func splitLines(content string) []string {
	if content == "" {
		return []string{}
	}
	return strings.Split(strings.TrimSuffix(content, "\n"), "\n")
}
