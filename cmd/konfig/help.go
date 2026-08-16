package main

import (
	"flag"
	"fmt"
	"os"
	"strings"
)

// Per-subcommand help.
//
// `konfig run -h` printed a bare flag dump: no synopsis, no example, and no
// mention of the two rules that decide what a run actually targets - that
// `--fact` is repeatable and ANDs, and that a glob value switches the operator
// from equals to matches. Both lived only in the docs, which is the wrong place
// for a rule you need at the moment you are typing the command. salt is
// notoriously hard to learn; this is the cheapest place to be better than it.

// synopsis describes one subcommand for its own -h.
type synopsis struct {
	// use is the one-line form, without the leading "konfig".
	use string
	// what it does, in a sentence.
	summary string
	// examples worth having in front of you while typing, each a line of shell
	// optionally followed by a "# comment" the caller writes in.
	examples []string
	// notes are the rules that decide behaviour and are otherwise invisible.
	notes []string
}

// describe attaches a synopsis to a flag set, so -h leads with what the command
// is for and closes with examples, keeping the flag dump in between where it
// belongs.
func describe(fs *flag.FlagSet, s synopsis) {
	fs.Usage = func() {
		out := fs.Output()
		fmt.Fprintf(out, "konfig %s\n\n  %s\n", s.use, s.summary)

		fmt.Fprintf(out, "\nflags:\n")
		fs.PrintDefaults()

		if len(s.examples) > 0 {
			fmt.Fprintf(out, "\nexamples:\n")
			for _, example := range s.examples {
				fmt.Fprintf(out, "  %s\n", example)
			}
		}
		for _, note := range s.notes {
			fmt.Fprintf(out, "\n%s\n", strings.TrimSpace(note))
		}
	}
}

// helpRequested reports whether args ask for help. flag.ExitOnError already
// handles -h once parsing starts, but a command that validates its arguments
// before parsing (or takes a positional) can consult this first.
func helpRequested(args []string) bool {
	for _, arg := range args {
		switch arg {
		case "-h", "--help", "help":
			return true
		}
	}
	return false
}

// usageFor prints a subcommand's help to stderr, for the error paths that want
// to show it rather than only naming what was wrong.
func usageFor(fs *flag.FlagSet) {
	fs.SetOutput(os.Stderr)
	if fs.Usage != nil {
		fs.Usage()
	}
}
