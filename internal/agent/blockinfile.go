package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyBlockInFileResource manages a marked block of text within a file. The
// block is delimited by BEGIN/END marker comments so it can be updated in place
// or removed on a later converge.
func applyBlockInFileResource(block types.BlockInFile, test bool) (bool, string, error) {

	if block.Path == "" || block.Block == "" {
		return false, "", fmt.Errorf("block_in_file resource %q needs a path and a block", block.Name)
	}

	current, err := os.ReadFile(block.Path)
	if err != nil && !os.IsNotExist(err) {
		return false, "", err
	}

	updated, changed := reconcileBlock(string(current), block)
	if !changed {
		return false, "", nil
	}

	if test {
		if block.Ensure == "absent" {
			return true, "would remove", nil
		}
		return true, "would change", nil
	}

	if err := os.MkdirAll(filepath.Dir(block.Path), 0o755); err != nil {
		return false, "", err
	}
	if err := os.WriteFile(block.Path, []byte(updated), 0o644); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// reconcileBlock returns the file content with the marked block ensured present
// (inserted in place if it already exists, else appended) or absent, and whether
// it changed. Pure, so it can be tested directly.
func reconcileBlock(current string, block types.BlockInFile) (string, bool) {

	marker := block.Marker
	if marker == "" {
		marker = block.Name
	}
	begin := "# BEGIN konfig " + marker
	end := "# END konfig " + marker

	lines := strings.Split(current, "\n")

	beginIdx, endIdx := -1, -1
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == begin {
			beginIdx = i
		}
		if trimmed == end && beginIdx >= 0 {
			endIdx = i
			break
		}
	}
	exists := beginIdx >= 0 && endIdx >= 0

	if block.Ensure == "absent" {
		if !exists {
			return current, false
		}
		kept := append([]string{}, lines[:beginIdx]...)
		kept = append(kept, lines[endIdx+1:]...)
		return strings.Join(kept, "\n"), true
	}

	blockLines := []string{begin}
	blockLines = append(blockLines, strings.Split(strings.TrimRight(block.Block, "\n"), "\n")...)
	blockLines = append(blockLines, end)

	if exists {
		newLines := append([]string{}, lines[:beginIdx]...)
		newLines = append(newLines, blockLines...)
		newLines = append(newLines, lines[endIdx+1:]...)
		result := strings.Join(newLines, "\n")
		return result, result != current
	}

	base := current
	if base != "" && !strings.HasSuffix(base, "\n") {
		base += "\n"
	}
	result := base + strings.Join(blockLines, "\n") + "\n"
	return result, true
}
