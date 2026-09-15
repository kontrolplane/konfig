package middlewares

import "testing"

// The panic label must not carry a capability out of the URL.
//
// The git-source webhook is registered at /git-source/webhook/{secret}, and that
// secret is what lets an outside caller trigger a sync. Guard logs its label at
// error, so a panic anywhere in that handler wrote the organisation's webhook
// secret into the log - on the one code path nobody exercises deliberately, and
// at the level an aggregator is most likely to ship somewhere else.
//
// The first segment is enough to say which surface panicked; the stack Guard
// prints beside it says which handler. It also keeps the field bounded, which
// the raw path was not: every other Guard label in the codebase is a static
// string, so paths carrying ids made this one unboundedly wide for anything
// faceting on it.
func TestThePanicLabelCarriesNoCapability(t *testing.T) {

	cases := map[string]string{
		"/git-source/webhook/super-secret-value": "/git-source",
		"/agents/web-01/apply":                   "/agents",
		"/files/an-artifact-name":                "/files",
		"/health":                                "/health",
		"/":                                      "/",
		"":                                       "/",
	}

	for path, want := range cases {
		if got := firstPathSegment(path); got != want {
			t.Errorf("firstPathSegment(%q) = %q, want %q", path, got, want)
		}
	}
}
