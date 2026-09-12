package queries

import (
	"context"
	"errors"
	"testing"
)

// The context a query is given is the one it runs on.
//
// Every function here used to call db.Query or db.Exec, which is the context
// variant with context.Background() baked in, so the caller's context was not
// merely ignored - there was nowhere to put it. The regression this guards
// against is a function that takes a ctx to satisfy the signature and then
// quietly runs the statement without it, which reads identically at the call
// site and reintroduces exactly the problem.
//
// A context cancelled before the call is the cheap way to ask: the answer has to
// be an error rather than rows, and the rows are there to be returned. The
// in-flight half of the guarantee - that a query already running is cut short
// rather than left to finish - needs a query to hold open, so it lives in
// internal/storage's TestACancelledContextEndsAQueryThatIsStillRunning.
func TestAQueryRefusesToRunOnACancelledContext(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_cancellation_test")

	if _, err := CreateProfile(t.Context(), db, CreateProfileParams{
		OrganisationId: mine,
		Name:           "base",
		Document:       `profile "base" {}`,
	}); err != nil {
		t.Fatalf("creating a profile to read back: %v", err)
	}

	if profiles, err := ListProfiles(t.Context(), db, mine); err != nil || len(profiles) != 1 {
		t.Fatalf("ListProfiles = %d profiles, %v; want the one just written", len(profiles), err)
	}

	cancelled, cancel := context.WithCancel(t.Context())
	cancel()

	profiles, err := ListProfiles(cancelled, db, mine)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("ListProfiles on a cancelled context = %v, want context.Canceled", err)
	}
	if len(profiles) != 0 {
		t.Errorf("a cancelled read returned %d profiles; the context did not reach the query", len(profiles))
	}
}
