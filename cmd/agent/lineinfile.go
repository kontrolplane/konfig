package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyLineInFileResource ensures a single line is present or absent in a file.
func applyLineInFileResource(line types.LineInFile, test bool) (bool, string, error) {

	if line.Path == "" || line.Line == "" {
		return false, "", fmt.Errorf("line_in_file resource %q needs a path and a line", line.Name)
	}

	current, err := os.ReadFile(line.Path)
	if err != nil && !os.IsNotExist(err) {
		return false, "", err
	}

	updated, changed := reconcileLine(string(current), line)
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
func reconcileLine(current string, line types.LineInFile) (string, bool) {

	body := strings.TrimSuffix(current, "\n")
	existing := []string{}
	if body != "" {
		existing = strings.Split(body, "\n")
	}

	present := false
	kept := []string{}
	for _, l := range existing {
		if l == line.Line {
			present = true
			if line.Ensure == "absent" {
				continue
			}
		}
		kept = append(kept, l)
	}

	if line.Ensure == "absent" {
		if !present {
			return current, false
		}
		if len(kept) == 0 {
			return "", true
		}
		return strings.Join(kept, "\n") + "\n", true
	}

	if present {
		return current, false
	}
	kept = append(kept, line.Line)
	return strings.Join(kept, "\n") + "\n", true
}
