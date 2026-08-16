package controlplane

import (
	"net/http"

	"github.com/kontrolplane/konfig/internal/version"
	"github.com/kontrolplane/konfig/pkg/handlers"
)

// versionHandler answers with this build's identity. Public, like /health and
// /metrics: it names a build, never a fleet, and a console that cannot read it
// without a session could not warn about skew on the login page.
//
// That skew is not hypothetical: a field added to an API response rendered as
// "NaN" on every row of the fleet list until someone thought to rebuild the
// image. The console and the controlplane are deployed separately, so both sides
// have to be able to name their build for the comparison to mean anything.
func (cp *Controlplane) versionHandler(w http.ResponseWriter, r *http.Request) {
	handlers.JSON(w, http.StatusOK, version.Current())
}
