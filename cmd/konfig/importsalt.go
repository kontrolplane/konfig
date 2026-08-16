package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"text/tabwriter"

	"github.com/kontrolplane/konfig/pkg/saltimport"
)

// cmdImport translates a salt SLS tree into konfig HCL.
//
// It writes nothing without -o, because the first thing a team wants is the
// **size** of the migration, not a directory of files: how much of the tree is
// the fifteen resource types konfig already has, and how much is jinja doing
// something HCL cannot. The summary answers that in one run, and the pitch is
// not "it is automatic" but "you can see exactly what is left to do".
func cmdImport(args []string) error {

	if len(args) == 0 || args[0] != "salt" {
		return usageErrorf("usage: konfig import salt -d <dir> [-o <out>]")
	}

	fs := flag.NewFlagSet("import salt", flag.ExitOnError)
	dir := fs.String("d", ".", "salt state tree to read")
	out := fs.String("o", "", "write the translation into this directory (default: report only)")
	verbose := fs.Bool("v", false, "list every file, not only the ones needing work")
	describe(fs, synopsis{
		use:     "import salt -d <dir> [-o <out>]",
		summary: "translate a salt SLS tree into konfig HCL, and report what could not be translated.",
		examples: []string{
			"konfig import salt -d /srv/salt              # size the migration, write nothing",
			"konfig import salt -d /srv/salt -o ./config  # write the translation",
			"konfig import salt -d /srv/salt -v           # every file, not only the ones needing work",
		},
		notes: []string{`a one-time translation at author time: nothing in the converge path learns
to speak SLS. every state without a konfig equivalent becomes a commented
stub naming it, and every file is classified - translated, with-stubs, or
needs-rewrite - so the migration can be sized before it is committed to. a
partial translation you finish is useful; a quiet one is a trap.`},
	})
	fs.Parse(args[1:])

	summary, err := saltimport.TranslateTree(*dir)
	if err != nil {
		return err
	}
	if len(summary.Files) == 0 {
		return failedErrorf("no .sls files found in %s", *dir)
	}

	if *out != "" {
		if err := writeTranslation(summary, *out); err != nil {
			return err
		}
	}

	report(summary, *out, *verbose)

	// Exit 0: an import with work left is the expected outcome, not a failure.
	// Failing here would make the command unusable as the sizing tool it is.
	return nil
}

// writeTranslation writes each translated document, mirroring the source tree's
// shape so the layout a team already knows survives the move.
func writeTranslation(summary saltimport.Summary, out string) error {

	for _, file := range summary.Files {
		path := filepath.Join(out, filepath.FromSlash(saltimport.OutputPath(file.Path)))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}

		body := file.HCL
		// The notes ride with the file rather than only in the terminal: whoever
		// finishes the migration is reading the file, not this run's output.
		if len(file.Notes) > 0 {
			header := "# konfig import: this file needs attention.\n"
			for _, note := range file.Notes {
				header += "#   - " + note + "\n"
			}
			body = header + "\n" + body
		}
		// The translation arrives canonical from the package, so nothing is
		// re-formatted here: a comment header prepended to canonical HCL is
		// still canonical.
		if err := os.WriteFile(path, []byte(body+"\n"), 0o644); err != nil {
			return err
		}
	}
	return nil
}

// report prints the sizing summary: the number a team decides on.
func report(summary saltimport.Summary, out string, verbose bool) {

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "FILE\tRESULT\tNOTES")

	files := append([]saltimport.File{}, summary.Files...)
	// Worst first: the files needing work are what the reader is here for.
	sort.SliceStable(files, func(i, j int) bool {
		return rank(files[i].Class) < rank(files[j].Class)
	})

	for _, file := range files {
		if !verbose && file.Class == saltimport.Translated {
			continue
		}
		note := ""
		if len(file.Notes) > 0 {
			note = file.Notes[0]
			if len(file.Notes) > 1 {
				note += fmt.Sprintf(" (+%d more)", len(file.Notes)-1)
			}
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\n", file.Path, file.Class, note)
	}
	writer.Flush()

	total := len(summary.Files)
	fmt.Printf("\n%d file(s): %d translated, %d with stubs, %d need a rewrite\n",
		total, summary.Translated, summary.WithStubs, summary.NeedsWork)
	fmt.Printf("%d konfig resource(s) produced\n", summary.Resources)

	if out == "" {
		fmt.Println("\nnothing was written; pass -o <dir> to write the translation")
		return
	}
	fmt.Printf("\nwritten to %s; run `konfig fmt -d %s` and `konfig validate -d %s` next\n", out, out, out)
}

func rank(class saltimport.Classification) int {
	switch class {
	case saltimport.NeedsRewrite:
		return 0
	case saltimport.TranslatedWithStubs:
		return 1
	default:
		return 2
	}
}
