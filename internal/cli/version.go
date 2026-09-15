package cli

import (
	"encoding/json"
	"flag"
	"fmt"

	"github.com/kontrolplane/konfig/internal/version"
)

// cmdVersion prints the binary's version, commit, and build date, so a bug
// report can say which binary it came from and a CLI/controlplane skew is
// diagnosable. Local: no endpoint, no token, so bindCommon is deliberately not
// used here and -o is bound on its own.
//
// What the build actually is comes from internal/version, which is also where
// the linker stamps land; this only decides how the CLI prints it.
func cmdVersion(args []string) error {

	fs := flag.NewFlagSet("version", flag.ExitOnError)
	output := fs.String("o", "", "output format: json")
	if err := fs.Parse(args); err != nil {
		return err
	}

	// Checked here explicitly: version is the one command that never reaches
	// the controlplane, so it does not pass through do() where every other
	// command's format is validated.
	switch *output {
	case "", "json":
	default:
		return usageErrorf("unknown output format %q (json, or omit for the human rendering)", *output)
	}

	info := version.Current()

	if *output == "json" {
		encoded, err := json.MarshalIndent(info, "", "  ")
		if err != nil {
			return err
		}
		fmt.Println(string(encoded))
		return nil
	}

	commit := info.Commit
	if info.Modified {
		commit += " (modified)"
	}
	fmt.Printf("konfig %s\n", info.Version)
	fmt.Printf("commit:   %s\n", commit)
	fmt.Printf("built:    %s\n", info.Date)
	fmt.Printf("go:       %s %s\n", info.Go, info.Platform)
	return nil
}
