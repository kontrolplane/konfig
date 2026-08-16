package agent

import (
	"encoding/json"
	"fmt"

	"github.com/kontrolplane/konfig/internal/version"
)

// runVersion prints this agent's build, so a host that is misbehaving can be
// tied to a binary. The agent upgrades through a converge like anything else, so
// a fleet mid-rollout is deliberately running two versions and "which one is on
// this host" is a question with an answer worth having.
//
// What the build actually is comes from internal/version, which is also where
// the linker stamps land; this only decides how the agent prints it.
func runVersion(args []string) int {

	info := version.Current()

	if len(args) > 0 && (args[0] == "-o=json" || args[0] == "--json" || (args[0] == "-o" && len(args) > 1 && args[1] == "json")) {
		encoded, err := json.MarshalIndent(info, "", "  ")
		if err != nil {
			fmt.Println(err)
			return 1
		}
		fmt.Println(string(encoded))
		return 0
	}

	commit := info.Commit
	if info.Modified {
		commit += " (modified)"
	}
	fmt.Printf("konfig-agent %s\n", info.Version)
	fmt.Printf("commit:   %s\n", commit)
	fmt.Printf("built:    %s\n", info.Date)
	fmt.Printf("go:       %s %s\n", info.Go, info.Platform)
	return 0
}
