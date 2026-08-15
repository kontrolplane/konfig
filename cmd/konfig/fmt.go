package main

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
)

// cmdFmt rewrites every HCL file in a config repo to hclwrite's canonical form:
// the manifest plus every document, the same tree konfig validate reads. Purely
// local, so it runs in CI on config-repo pull requests next to validate.
//
// Writing in place is the default; -check writes nothing and exits non-zero
// naming the files that need formatting (the CI mode), and -diff prints a
// unified diff of what would change.
func cmdFmt(args []string) error {

	fs := flag.NewFlagSet("fmt", flag.ExitOnError)
	dir := fs.String("d", ".", "config repository directory")
	check := fs.Bool("check", false, "write nothing; list the files that need formatting and exit non-zero")
	diff := fs.Bool("diff", false, "print a unified diff of what would change")
	write := fs.Bool("w", false, "write the result back to each file (the default unless -check or -diff)")
	if err := fs.Parse(args); err != nil {
		return err
	}

	changed, scanned, problems, err := formatRepo(*dir)
	if err != nil {
		return err
	}

	// -check never writes, whatever else was asked for. Otherwise writing is the
	// default, and -diff alone means "show me, change nothing".
	inPlace := !*check && (*write || !*diff)

	for _, file := range changed {
		if *diff {
			fmt.Print(unifiedFormatDiff(file.path, file.original, file.formatted))
		}
		if inPlace {
			if err := replaceFile(filepath.Join(*dir, filepath.FromSlash(file.path)), file.formatted); err != nil {
				return err
			}
		}
		if !*diff {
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

	if !*diff {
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

	// The manifest first, since it is the entry point a reader looks for; the
	// walk's lexical order is kept for the rest.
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

// diffContext is how many unchanged lines to show around a change.
const diffContext = 3

// maxDiffCells bounds the LCS table. Above it the diff degrades to "the whole
// file was replaced", which is still correct output, just less readable - and no
// hand-written config repo comes near the bound.
const maxDiffCells = 4_000_000

// formatOp is one line of a diff: kind is ' ' (context), '-' or '+'.
type formatOp struct {
	kind byte
	text string
}

// unifiedFormatDiff renders original -> formatted for one file as a unified
// diff with a/ b/ prefixes, so the output of `konfig fmt -diff` is a patch
// `git apply` accepts. Returns "" when the two are identical.
func unifiedFormatDiff(path string, original, formatted []byte) string {

	ops := diffOps(splitDiffLines(original), splitDiffLines(formatted))

	// Running line numbers: before[i]/after[i] is the 1-based line op i occupies
	// in the original/formatted file (for a line the side does not have, the
	// number of the next line on that side).
	before := make([]int, len(ops)+1)
	after := make([]int, len(ops)+1)
	oldLine, newLine := 1, 1
	changes := 0
	for i, op := range ops {
		before[i], after[i] = oldLine, newLine
		if op.kind != '+' {
			oldLine++
		}
		if op.kind != '-' {
			newLine++
		}
		if op.kind != ' ' {
			changes++
		}
	}
	before[len(ops)], after[len(ops)] = oldLine, newLine
	if changes == 0 {
		return ""
	}

	var out strings.Builder
	fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", path, path)

	for start := 0; start < len(ops); {

		if ops[start].kind == ' ' {
			start++
			continue
		}

		// Grow the hunk while the next change is close enough that the context
		// around both would overlap.
		last := start
		for next := start + 1; next < len(ops); next++ {
			if ops[next].kind != ' ' {
				last = next
				continue
			}
			if next-last > 2*diffContext {
				break
			}
		}

		from := max(start-diffContext, 0)
		to := min(last+diffContext+1, len(ops))

		oldCount, newCount := 0, 0
		for _, op := range ops[from:to] {
			if op.kind != '+' {
				oldCount++
			}
			if op.kind != '-' {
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
			out.WriteByte(op.kind)
			out.WriteString(op.text)
			out.WriteByte('\n')
		}

		start = to
	}

	return out.String()
}

// diffOps aligns two line slices on their longest common subsequence and
// returns the edit script. Small inputs only (see maxDiffCells), which a config
// repo always is.
func diffOps(from, to []string) []formatOp {

	replace := func() []formatOp {
		ops := make([]formatOp, 0, len(from)+len(to))
		for _, line := range from {
			ops = append(ops, formatOp{'-', line})
		}
		for _, line := range to {
			ops = append(ops, formatOp{'+', line})
		}
		return ops
	}

	if len(from)*len(to) > maxDiffCells {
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

	ops := []formatOp{}
	i, j := 0, 0
	for i < len(from) && j < len(to) {
		switch {
		case from[i] == to[j]:
			ops = append(ops, formatOp{' ', from[i]})
			i++
			j++
		case table[(i+1)*columns+j] >= table[i*columns+j+1]:
			ops = append(ops, formatOp{'-', from[i]})
			i++
		default:
			ops = append(ops, formatOp{'+', to[j]})
			j++
		}
	}
	for ; i < len(from); i++ {
		ops = append(ops, formatOp{'-', from[i]})
	}
	for ; j < len(to); j++ {
		ops = append(ops, formatOp{'+', to[j]})
	}
	return ops
}

// splitDiffLines splits content into lines, dropping the empty element a
// trailing newline leaves behind. Both sides of a format diff end the same way
// (hclwrite.Format never adds or removes a newline), so no "\ No newline"
// marker is needed.
func splitDiffLines(content []byte) []string {

	text := string(content)
	if text == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(text, "\n"), "\n")
}
