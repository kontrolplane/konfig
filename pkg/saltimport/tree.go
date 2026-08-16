package saltimport

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// TranslateTree walks an SLS tree and translates every .sls file in it.
//
// Pillar is read as well as state: a pillar tree is data, so it becomes `value`
// blocks rather than resources, and a migration that moved the states and left
// the data behind would converge a fleet to a document full of unresolved names.
func TranslateTree(dir string) (Summary, error) {

	summary := Summary{Files: []File{}}

	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			// A salt tree carries .git and, often, a python virtualenv; neither is
			// state.
			if strings.HasPrefix(entry.Name(), ".") {
				return fs.SkipDir
			}
			return nil
		}
		if filepath.Ext(entry.Name()) != ".sls" {
			return nil
		}

		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}

		relative, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)

		// top.sls is salt's targeting map, not a state document: it becomes
		// profiles and selectors in konfig.hcl, which is a manifest decision an
		// operator makes rather than a translation.
		if relative == "top.sls" {
			summary.Files = append(summary.Files, File{
				Path:  relative,
				Class: NeedsRewrite,
				HCL:   commentBlock(relative, string(content)),
				Notes: []string{
					"top.sls is salt's targeting map: in konfig it becomes `profile` blocks in " +
						"konfig.hcl with `requirement` selectors over facts, which is a decision " +
						"rather than a translation",
				},
			})
			summary.NeedsWork++
			return nil
		}

		file := TranslateFile(relative, string(content))
		summary.Files = append(summary.Files, file)

		switch file.Class {
		case Translated:
			summary.Translated++
		case TranslatedWithStubs:
			summary.WithStubs++
		case NeedsRewrite:
			summary.NeedsWork++
		}
		summary.Resources += countResources(file.HCL)
		return nil
	})
	if err != nil {
		return Summary{}, err
	}

	return summary, nil
}

// countResources counts the HCL blocks a translation produced, for the sizing
// number. Commented stubs are not resources, which is the point of counting.
func countResources(hcl string) int {
	count := 0
	for _, line := range strings.Split(hcl, "\n") {
		if strings.HasPrefix(line, "#") || !strings.HasSuffix(line, "{") {
			continue
		}
		count++
	}
	return count
}

// OutputPath is where a translated file lands in the config repo: an SLS tree's
// directories map onto konfig documents one for one, so the shape a team already
// knows survives the move.
func OutputPath(sourcePath string) string {
	return strings.TrimSuffix(sourcePath, ".sls") + ".hcl"
}
