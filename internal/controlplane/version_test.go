package controlplane

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kontrolplane/konfig/internal/version"
)

// /version is what makes a rollout checkable and skew diagnosable, so it answers
// without a session (like /health) and always names a build, even from a `go
// build` with no linker stamps.
//
// Unstamped is the case that has to keep working: never empty, never a lie.
func TestVersionEndpoint(t *testing.T) {

	cp := NewControlplane(nil, nil)
	recorder := httptest.NewRecorder()

	cp.versionHandler(recorder, httptest.NewRequest(http.MethodGet, "/version", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}

	var info version.Info
	if err := json.Unmarshal(recorder.Body.Bytes(), &info); err != nil {
		t.Fatalf("decoding: %v (body %s)", err, recorder.Body.String())
	}

	for field, value := range map[string]string{
		"version":  info.Version,
		"commit":   info.Commit,
		"date":     info.Date,
		"go":       info.Go,
		"platform": info.Platform,
	} {
		if value == "" {
			t.Errorf("%s is empty: an unstamped build must still identify itself", field)
		}
	}
}
