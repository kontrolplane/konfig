package queries

import (
	"testing"

	"github.com/google/uuid"
)

// The agent enrolment token is how a machine that has never spoken to the
// controlplane says which tenant it belongs to. It is a bearer credential with no
// second factor, so the resolution below decides which organisation's
// configuration a host is handed - and a regeneration is how an operator cuts off
// every machine still holding the old one.

// The token resolves to exactly one organisation, and an unknown one resolves to
// nothing rather than to an error. "No organisation owns this token" is an
// ordinary answer - an agent configured against a deployment it was never enrolled
// in - and the enrolment path turns it into a refusal.
func TestOrganisationByAgentToken(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_agent_token_test")

	if _, err := db.Exec(`UPDATE organisations SET agent_token = 'ours' WHERE id = $1`, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE organisations SET agent_token = 'theirs' WHERE id = $1`, theirs); err != nil {
		t.Fatal(err)
	}

	resolved, err := OrganisationByAgentToken(t.Context(), db, "ours")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != mine {
		t.Errorf("the token resolved to %s, want %s: an agent would be handed the wrong tenant's configuration", resolved, mine)
	}

	cases := map[string]string{
		"an unknown token": "never-issued",
		"an empty token":   "",
	}
	for name, token := range cases {
		t.Run(name, func(t *testing.T) {
			resolved, err := OrganisationByAgentToken(t.Context(), db, token)
			if err != nil {
				t.Fatalf("resolving %q errored rather than answering: %v", token, err)
			}
			if resolved != uuid.Nil {
				t.Errorf("%q resolved to organisation %s", token, resolved)
			}
		})
	}
}

// An empty token must never match an organisation whose column is NULL, which is
// what a deployment created before tokens were auto-issued looks like. Matching
// would enrol an agent carrying no token at all into a real tenant.
func TestAnEmptyAgentTokenMatchesNoOrganisation(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_agent_token_empty_test")

	if _, err := db.Exec(`UPDATE organisations SET agent_token = NULL WHERE id = $1`, mine); err != nil {
		t.Fatal(err)
	}

	resolved, err := OrganisationByAgentToken(t.Context(), db, "")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != uuid.Nil {
		t.Errorf("an agent presenting no token was resolved to organisation %s", resolved)
	}

	token, err := GetAgentToken(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		t.Errorf("a token-less organisation reported %q", token)
	}
}

// Regenerating is how an operator revokes: the new token has to be different, it
// has to resolve to the same organisation, and the old one has to stop resolving
// to anything. A regeneration that left the old token working would be a
// revocation that revoked nothing.
func TestRegenerateAgentTokenRevokesTheOldOne(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_agent_token_regenerate_test")

	if _, err := db.Exec(`UPDATE organisations SET agent_token = 'original' WHERE id = $1`, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE organisations SET agent_token = 'theirs' WHERE id = $1`, theirs); err != nil {
		t.Fatal(err)
	}

	fresh, err := RegenerateAgentToken(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if fresh == "" || fresh == "original" {
		t.Fatalf("regenerated token = %q, want a new one", fresh)
	}

	stored, err := GetAgentToken(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if stored != fresh {
		t.Errorf("the stored token is %q, but %q was returned to the operator", stored, fresh)
	}

	resolved, err := OrganisationByAgentToken(t.Context(), db, fresh)
	if err != nil {
		t.Fatal(err)
	}
	if resolved != mine {
		t.Errorf("the fresh token resolved to %s, want %s", resolved, mine)
	}

	if resolved, err = OrganisationByAgentToken(t.Context(), db, "original"); err != nil {
		t.Fatal(err)
	}
	if resolved != uuid.Nil {
		t.Error("the old token still resolves: a regeneration that does not revoke is not a revocation")
	}

	// And it did not disturb the other tenant, whose agents are still enrolling
	// against a token nobody asked to rotate.
	if other, err := GetAgentToken(t.Context(), db, theirs); err != nil || other != "theirs" {
		t.Errorf("another organisation's token changed to %q (%v)", other, err)
	}
}

// Every regeneration issues a distinct value. A generator that repeated itself
// would eventually hand two organisations the same token, and the resolution
// above would silently start answering with whichever row postgres reached first.
func TestRegenerateAgentTokenIssuesDistinctValues(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_agent_token_distinct_test")

	seen := map[string]bool{}
	for range 5 {
		token, err := RegenerateAgentToken(t.Context(), db, mine)
		if err != nil {
			t.Fatal(err)
		}
		if seen[token] {
			t.Fatalf("the same token was issued twice: %q", token)
		}
		seen[token] = true
	}
}

// Asking for the token of an organisation that does not exist is an error, not an
// empty string: the caller is about to show it to an operator as the value their
// agents should carry.
func TestGetAgentTokenReportsAMissingOrganisation(t *testing.T) {

	db, _, _ := twoOrgs(t, "konfig_queries_agent_token_missing_test")

	if _, err := GetAgentToken(t.Context(), db, uuid.New()); err == nil {
		t.Error("an organisation that does not exist reported a token")
	}
}
