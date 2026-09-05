// Package version is what any konfig binary can say about itself.
//
// The agent, the controlplane and the CLI each carried their own copy of this:
// the same three linker variables, the same struct, and the same fifty-line
// resolve-stamps-then-fall-back-to-build-info function, three times. They were
// identical by intent and only by intent - nothing made them stay that way, and
// the JSON field names had to match across all three because the console
// compares its build against the controlplane's and `konfig version -o json` is
// documented as having one shape whichever binary answers it.
//
// One package, one stamp target. The per-binary difference - how a version is
// printed, or that the controlplane serves it over HTTP - stays with the binary.
package version

import (
	"runtime"
	"runtime/debug"
)

// Stamped by the linker at build time; see the Makefile's LDFLAGS and the
// release workflow.
//
//	go build -ldflags "-X github.com/kontrolplane/konfig/internal/version.buildVersion=v0.1.0 ..."
//
// These have to exist for the stamp to land anywhere: -X against a binary with
// no such variable is silently ignored by the linker, which is how the agent -
// the one binary an operator downloads rather than builds - once shipped with a
// Makefile and a release pipeline that had nothing to write to.
var (
	buildVersion string
	buildCommit  string
	buildDate    string
)

// Info is what `konfig version -o json`, `konfig-agent version -o json` and the
// controlplane's GET /version all return. One shape describes any konfig binary,
// which is what lets the console compare its own build against the
// controlplane's and warn about skew.
type Info struct {
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Date     string `json:"date"`
	Modified bool   `json:"modified"`
	Go       string `json:"go"`
	Platform string `json:"platform"`
}

// Current resolves what this binary can say about itself: the linker stamps win,
// and whatever they left empty comes from the module's embedded build info, so a
// plain `go build`, a `go run` or a `go install module@version` still reports a
// real commit and date rather than "unknown".
func Current() Info {

	info := Info{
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
