package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyLineInFileResource ensures a single line is present or absent in a file.
func applyLineInFileResource(line types.LineInFile, test bool) (bool, string, error) {

	if line.Path == "" {
		return false, "", fmt.Errorf("line_in_file resource %q needs a path", line.Name)
	}
	// A pattern-only removal ("drop any PermitRootLogin directive") is the one
	// form that does not declare a line of its own.
	if line.Line == "" && !(line.Ensure == "absent" && line.Regexp != "") {
		return false, "", fmt.Errorf("line_in_file resource %q needs a line", line.Name)
	}

	current, err := os.ReadFile(line.Path)
	if err != nil && !os.IsNotExist(err) {
		return false, "", err
	}

	updated, changed, err := reconcileLine(string(current), line)
	if err != nil {
		return false, "", err
	}
	if !changed {
		return false, "", nil
	}

	if test {
		if line.Ensure == "absent" {
			return true, "would remove", nil
		}
		return true, "would change", nil
	}

	if err := os.MkdirAll(filepath.Dir(line.Path), 0o755); err != nil {
		return false, "", err
	}
	if err := os.WriteFile(line.Path, []byte(updated), 0o644); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// reconcileLine returns the file content with the line ensured present or absent
// and whether it changed. It is pure so it can be tested directly.
//
// With a Regexp the resource owns every line matching it: the first match is
// rewritten to Line in place and any further match is dropped. That is what makes
// `PermitRootLogin no` actually take effect - appending it below an existing
// `PermitRootLogin yes` leaves sshd honouring the first line, so the host ends up
// the opposite of what was declared while the report reads "changed".
func reconcileLine(current string, line types.LineInFile) (string, bool, error) {

	matches, err := lineMatcher(line)
	if err != nil {
		return current, false, err
	}

	existing := contentLines(current)

	if line.Ensure == "absent" {
		kept := []string{}
		for _, candidate := range existing {
			if matches(candidate) {
				continue
			}
			kept = append(kept, candidate)
		}
		if sameLines(existing, kept) {
			return current, false, nil
		}
		return joinLines(kept), true, nil
	}

	replaced := false
	kept := []string{}
	for _, candidate := range existing {
		if !matches(candidate) {
			kept = append(kept, candidate)
			continue
		}
		if replaced {
			// A duplicate directive: the first occurrence already carries the
			// declared value, and leaving the rest would let a later one win in
			// the readers that take the last occurrence.
			continue
		}
		replaced = true
		kept = append(kept, line.Line)
	}

	if !replaced {
		kept, err = insertLine(existing, line)
		if err != nil {
			return current, false, err
		}
	}

	if sameLines(existing, kept) {
		return current, false, nil
	}

	return joinLines(kept), true, nil
}

// lineMatcher returns the predicate deciding which existing lines the resource
// owns. Without a Regexp it is the literal comparison konfig has always used, so
// documents written before regexp existed behave identically. With one, literal
// equality still counts as a match: a pattern that does not match the resource's
// own line would otherwise append a fresh copy on every single converge.
func lineMatcher(line types.LineInFile) (func(string) bool, error) {

	if line.Regexp == "" {
		return func(candidate string) bool { return candidate == line.Line }, nil
	}

	pattern, err := regexp.Compile(line.Regexp)
	if err != nil {
		return nil, fmt.Errorf("line_in_file resource %q has an invalid regexp %q: %w", line.Name, line.Regexp, err)
	}

	return func(candidate string) bool {
		if line.Line != "" && candidate == line.Line {
			return true
		}
		return pattern.MatchString(candidate)
	}, nil
}

// insertLine returns the lines with the new one placed at its anchor: after the
// first line matching After, or before the first line matching Before. An anchor
// that matches nothing falls back to appending, so a file that has not grown its
// section header yet still gets the directive.
func insertLine(existing []string, line types.LineInFile) ([]string, error) {

	// Before wins when both are set; `konfig validate` rejects that combination,
	// so this only decides for a state that reached the agent by another route.
	anchors := []struct {
		field   string
		pattern string
		offset  int
	}{
		{"before", line.Before, 0},
		{"after", line.After, 1},
	}

	for _, anchor := range anchors {
		if anchor.pattern == "" {
			continue
		}
		compiled, err := regexp.Compile(anchor.pattern)
		if err != nil {
			return nil, fmt.Errorf("line_in_file resource %q has an invalid %s pattern %q: %w", line.Name, anchor.field, anchor.pattern, err)
		}
		for index, candidate := range existing {
			if !compiled.MatchString(candidate) {
				continue
			}
			at := index + anchor.offset
			inserted := append([]string{}, existing[:at]...)
			inserted = append(inserted, line.Line)
			return append(inserted, existing[at:]...), nil
		}
	}

	return append(append([]string{}, existing...), line.Line), nil
}

// contentLines splits file content into lines, ignoring the trailing newline so a
// round trip does not grow an empty last line. (pkg/diff.Lines has the same
// shape but returns nil for empty content; this one must yield no lines at all,
// and the two are kept apart deliberately.)
func contentLines(current string) []string {

	body := strings.TrimSuffix(current, "\n")
	if body == "" {
		return []string{}
	}

	return strings.Split(body, "\n")
}

// joinLines renders lines back to file content with a trailing newline; no lines
// means an empty file rather than a lone newline.
func joinLines(lines []string) string {

	if len(lines) == 0 {
		return ""
	}

	return strings.Join(lines, "\n") + "\n"
}

// sameLines reports whether reconciliation left the file untouched. Comparing
// lines rather than the rendered string keeps a file with no trailing newline
// from being reported as changed on every converge.
func sameLines(before, after []string) bool {

	if len(before) != len(after) {
		return false
	}
	for index := range before {
		if before[index] != after[index] {
			return false
		}
	}

	return true
}
