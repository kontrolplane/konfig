package cli

import (
	"bytes"
	"flag"
	"fmt"
	iofs "io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclsyntax"
	"github.com/hashicorp/hcl/v2/hclwrite"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/diff"
)

// cmdFmt rewrites every HCL file in a config repo to hclwrite's canonical form:
// the manifest plus every document, the same tree konfig validate reads. Purely
// local, so it runs in CI on config-repo pull requests next to validate.
//
// Writing in place is the default; -check writes nothing and exits non-zero
// naming the files that need formatting (the CI mode), and -diff prints a
// unified diff of what would change.
//
// -check never writes, whatever else was asked for. Otherwise writing is
// the default, and -diff alone means "show me, change nothing".
func cmdFmt(args []string) error {

	fs := flag.NewFlagSet("fmt", flag.ExitOnError)
	dir := fs.String("d", ".", "config repository directory")
	check := fs.Bool("check", false, "write nothing; list the files that need formatting and exit non-zero")
	showDiff := fs.Bool("diff", false, "print a unified diff of what would change")
	write := fs.Bool("w", false, "write the result back to each file (the default unless -check or -diff)")
	describe(fs, synopsis{
		use:     "fmt [-d <dir>] [-check] [-diff] [-w]",
		summary: "rewrite a config repo's HCL to canonical form: no controlplane, no network.",
		examples: []string{
			"konfig fmt                      # format in place",
			"konfig fmt -check               # in CI: write nothing, exit 1 if anything needs it",
			"konfig fmt -diff                # show what would change, as a patch",
		},
		notes: []string{`covers the manifest and every document. files/ is skipped: an artifact is
delivered to agents byte for byte, so an .hcl there is content, not config.
a file that does not parse is reported and left alone.`},
	})
	if err := fs.Parse(args); err != nil {
		return err
	}

	changed, scanned, problems, err := formatRepo(*dir)
	if err != nil {
		return err
	}

	inPlace := !*check && (*write || !*showDiff)

	for _, file := range changed {
		if *showDiff {
			fmt.Println(diff.UnifiedFile(file.path, string(file.original), string(file.formatted)))
		}
		if inPlace {
			if err := replaceFile(filepath.Join(*dir, filepath.FromSlash(file.path)), file.formatted); err != nil {
				return err
			}
		}
		if !*showDiff {
			fmt.Println(file.path)
		}
	}

	for _, problem := range problems {
		fmt.Fprintln(os.Stderr, "problem:", problem)
	}
	if len(problems) > 0 {
		return fmt.Errorf("%d file(s) could not be parsed in %s", len(problems), *dir)
	}

	if *check && len(changed) > 0 {
		return fmt.Errorf("%d of %d file(s) need formatting", len(changed), scanned)
	}

	if !*showDiff {
		switch {
		case len(changed) == 0:
			fmt.Printf("formatted: %d file(s) already canonical\n", scanned)
		case inPlace:
			fmt.Printf("formatted: %d of %d file(s) rewritten\n", len(changed), scanned)
		default:
			fmt.Printf("formatted: %d of %d file(s) need formatting\n", len(changed), scanned)
		}
	}
	return nil
}

// formatCandidate is one file whose canonical form differs from what is on disk.
type formatCandidate struct {
	path      string // relative to the repo directory, slash-separated
	original  []byte
	formatted []byte
}

// formatRepo formats every HCL file under dir in memory and returns the ones
// that differ, how many were scanned, and a problem per file that could not be
// parsed. Nothing is written: the caller decides that.
//
// A file that fails to parse is never formatted. hclwrite's formatter is a token
// re-spacer, not a parser, so on invalid input it happily emits mangled output
// (`path = ` loses the trailing space that shows where the value should go) -
// which is exactly the change an operator would have the hardest time undoing.
func formatRepo(dir string) (changed []formatCandidate, scanned int, problems []string, err error) {

	files, err := hclFiles(dir)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(files) == 0 {
		return nil, 0, nil, fmt.Errorf("no .hcl files found in %s", dir)
	}

	for _, relative := range files {
		original, readErr := os.ReadFile(filepath.Join(dir, filepath.FromSlash(relative)))
		if readErr != nil {
			return nil, 0, nil, readErr
		}
		scanned++

		if _, diagnostics := hclsyntax.ParseConfig(original, relative, hcl.Pos{Line: 1, Column: 1}); diagnostics.HasErrors() {
			for _, diagnostic := range diagnostics.Errs() {
				problems = append(problems, diagnostic.Error())
			}
			continue
		}

		formatted := hclwrite.Format(original)
		if !bytes.Equal(original, formatted) {
			changed = append(changed, formatCandidate{path: relative, original: original, formatted: formatted})
		}
	}

	return changed, scanned, problems, nil
}

// hclFiles lists the .hcl files of a config repo, relative to dir and
// slash-separated, in lexical order.
//
// The set is the manifest plus every document, found by walking rather than by
// following the manifest, so a document not yet referenced from konfig.hcl is
// still formatted. Dot directories (.git) are skipped, as is files/: those are
// file-store artifacts delivered to agents byte for byte, and an .hcl artifact
// (a nomad job, a packer template) is content, not konfig config. Symlinks are
// left alone rather than written through.
//
// The manifest first, since it is the entry point a reader looks for; the
// walk's lexical order is kept for the rest.
func hclFiles(dir string) ([]string, error) {

	var files []string
	err := filepath.WalkDir(dir, func(path string, entry iofs.DirEntry, walkErr error) error {

		if walkErr != nil {
			return walkErr
		}

		relative, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)

		if entry.IsDir() {
			if relative == "." {
				return nil
			}
			if strings.HasPrefix(entry.Name(), ".") || relative == "files" {
				return iofs.SkipDir
			}
			return nil
		}

		if !entry.Type().IsRegular() || filepath.Ext(entry.Name()) != ".hcl" {
			return nil
		}
		files = append(files, relative)
		return nil
	})
	if err != nil {
		return nil, err
	}

	for i, file := range files {
		if file == config.ManifestFile {
			copy(files[1:i+1], files[0:i])
			files[0] = file
			break
		}
	}
	return files, nil
}

// replaceFile writes content over path via a temporary file in the same
// directory and a rename, so an interrupted or failed write leaves the original
// intact rather than truncated.
func replaceFile(path string, content []byte) error {

	info, err := os.Stat(path)
	if err != nil {
		return err
	}

	temporary, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".fmt")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())

	if err := temporary.Chmod(info.Mode().Perm()); err != nil {
		temporary.Close()
		return err
	}
	if _, err := temporary.Write(content); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(temporary.Name(), path)
}
