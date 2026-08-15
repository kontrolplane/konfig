package main

import (
	"net/http"
	"runtime"
	"runtime/debug"

	"github.com/kontrolplane/konfig/pkg/handlers"
)

// What this controlplane can say about itself.
//
// The binary carried no version at all: `make build` stamped the CLI and nothing
// else, `/health` answers a bare 200, and there was no endpoint that said which
// build was serving. So an operator mid-rollout could not confirm what was live,
// and a console served from anywhere other than this process (the compose stack
// runs it from a vite container) could not notice that it was talking to an older
// controlplane than it was built against. That skew is not hypothetical: a field
// added to an API response rendered as "NaN" on every row of the fleet list until
// someone thought to rebuild the image.
//
// Stamped by the Makefile, with the module's embedded build info as the fallback
// so `go build ./...` and `go run` still report a real commit.
var (
	buildVersion string
	buildCommit  string
	buildDate    string
)

// versionInfo is the payload of GET /version. The field names match
// `konfig version -o json`, so one shape describes any konfig binary.
type versionInfo struct {
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Date     string `json:"date"`
	Modified bool   `json:"modified"`
	Go       string `json:"go"`
	Platform string `json:"platform"`
}

// versionHandler answers with this build's identity. Public, like /health and
// /metrics: it names a build, never a fleet, and a console that cannot read it
// without a session could not warn about skew on the login page.
func (cp *Controlplane) versionHandler(w http.ResponseWriter, r *http.Request) {
	handlers.JSON(w, http.StatusOK, currentVersion())
}

// currentVersion resolves what this binary knows about itself: the linker stamps
// win, and whatever they left empty comes from the embedded build info.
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
