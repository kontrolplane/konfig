package main

import (
	"encoding/json"
	"fmt"
	"runtime"
	"runtime/debug"
)

// Stamped by the linker at build time; see the Makefile's LDFLAGS and the
// release workflow.
//
//	go build -ldflags "-X main.buildVersion=v0.1.0 -X main.buildCommit=abc1234 -X main.buildDate=..."
//
// These have to exist for the stamp to land anywhere: `-X main.buildVersion=...`
// against a binary with no such variable is silently ignored by the linker, so
// the agent - the one binary an operator downloads rather than builds - was
// being "stamped" by a Makefile and a release pipeline that had nothing to write
// to, and reported nothing.
var (
	buildVersion string
	buildCommit  string
	buildDate    string
)

// versionInfo is what `konfig-agent version` reports, in the same shape and with
// the same field names `konfig version -o json` and the controlplane's /version
// use, so one shape describes any konfig binary.
type versionInfo struct {
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Date     string `json:"date"`
	Modified bool   `json:"modified"`
	Go       string `json:"go"`
	Platform string `json:"platform"`
}

// runVersion prints this agent's build, so a host that is misbehaving can be
// tied to a binary. The agent upgrades through a converge like anything else, so
// a fleet mid-rollout is deliberately running two versions and "which one is on
// this host" is a question with an answer worth having.
func runVersion(args []string) int {

	info := currentVersion()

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

// currentVersion resolves what this binary can say about itself: the linker
// stamps win, and whatever they left empty comes from the module's embedded
// build info, so a plain `go build` still reports a real commit and date rather
// than "unknown".
func currentVersion() versionInfo {

	info := versionInfo{
		Version:  buildVersion,
		Commit:   buildCommit,
		Date:     buildDate,
		Go:       runtime.Version(),
		Platform: runtime.GOOS + "/" + runtime.GOARCH,
	}

	if build, ok := debug.ReadBuildInfo(); ok {

		if info.Version == "" && build.Main.Version != "" {
			info.Version = build.Main.Version
		}

		for _, setting := range build.Settings {
			switch setting.Key {
			case "vcs.revision":
				if info.Commit == "" {
					info.Commit = setting.Value
				}
			case "vcs.time":
				if info.Date == "" {
					info.Date = setting.Value
				}
			case "vcs.modified":
				info.Modified = info.Modified || setting.Value == "true"
			}
		}
	}

	if info.Version == "" {
		info.Version = "dev"
	}
	if info.Commit == "" {
		info.Commit = "unknown"
	}
	if info.Date == "" {
		info.Date = "unknown"
	}
	return info
}
