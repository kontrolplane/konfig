package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"runtime"
	"runtime/debug"
)

// Stamped by the linker at build time; see the Makefile's LDFLAGS.
//
//	go build -ldflags "-X main.buildVersion=v0.1.0 -X main.buildCommit=abc1234 -X main.buildDate=..."
var (
	buildVersion string
	buildCommit  string
	buildDate    string
)

// versionInfo is what `konfig version` reports, and the shape of its -o json.
type versionInfo struct {
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Date     string `json:"date"`
	Modified bool   `json:"modified"`
	Go       string `json:"go"`
	Platform string `json:"platform"`
}

// cmdVersion prints the binary's version, commit, and build date, so a bug
// report can say which binary it came from and a CLI/controlplane skew is
// diagnosable. Local: no endpoint, no token, so bindCommon is deliberately not
// used here and -o is bound on its own.
func cmdVersion(args []string) error {

	fs := flag.NewFlagSet("version", flag.ExitOnError)
	output := fs.String("o", "", "output format: json")
	if err := fs.Parse(args); err != nil {
		return err
	}

	info := currentVersion()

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

// currentVersion resolves what this binary can say about itself: the linker
// stamps win, and whatever they left empty comes from the module's embedded
// build info, so `go install` and `go run` still report a real commit and date
// rather than "unknown".
func currentVersion() versionInfo {

	info := versionInfo{
		Version:  buildVersion,
		Commit:   buildCommit,
		Date:     buildDate,
		Go:       runtime.Version(),
		Platform: runtime.GOOS + "/" + runtime.GOARCH,
	}

	if build, ok := debug.ReadBuildInfo(); ok {

		// "(devel)" for a build from a working tree, the module version for a
		// `go install module@version`.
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
