package orgsecrets

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// The scrubber's contract is negative: after it runs, the secret is not in the
// text. Every test here asserts that directly rather than asserting a particular
// marker in a particular place, because the failure being guarded against is a
// leak, not a formatting change.

const secret = "s3cr3t-p4ssw0rd-value"

func scrubbed(plaintexts []string, text string) string {
	return newRedactor(plaintexts).scrub(text)
}

// The behaviour that already existed, kept: an exact plaintext goes.
func TestTheLiteralPlaintextIsStillReplaced(t *testing.T) {

	got := scrubbed([]string{secret}, "connecting with "+secret+" failed")

	if strings.Contains(got, secret) {
		t.Errorf("the plaintext survived: %q", got)
	}
	if !strings.Contains(got, redactionMarker) {
		t.Errorf("nothing was redacted: %q", got)
	}
}

// The one the roadmap named. A command that pipes a value through `base64`, a
// rendered Kubernetes Secret, a Basic auth header.
func TestBase64OfASecretIsRedacted(t *testing.T) {

	encodings := map[string]string{
		"standard":          base64.StdEncoding.EncodeToString([]byte(secret)),
		"standard unpadded": base64.RawStdEncoding.EncodeToString([]byte(secret)),
		"url":               base64.URLEncoding.EncodeToString([]byte(secret)),
		"url unpadded":      base64.RawURLEncoding.EncodeToString([]byte(secret)),
	}

	for name, encoded := range encodings {
		t.Run(name, func(t *testing.T) {
			got := scrubbed([]string{secret}, "token: "+encoded)
			if strings.Contains(got, encoded) {
				t.Errorf("the %s encoding of the secret survived: %q", name, got)
			}
		})
	}
}

// A secret inside a larger base64 blob does not encode to its own standalone
// encoding unless it happens to start on a three-byte boundary, which is the
// case a naive base64 variant misses on two occasions out of three.
//
// The middle of the secret's run is what can be matched; the two bytes at
// each end share their bits with what surrounds them. What must not happen
// is the whole value surviving.
func TestASecretEmbeddedInABase64BlobIsRedacted(t *testing.T) {

	for _, prefix := range []string{"", "x", "xy", "xyz", "xyzw"} {
		blob := base64.StdEncoding.EncodeToString([]byte(prefix + secret + "-and-then-some-trailing-content"))

		got := scrubbed([]string{secret}, "kind: Secret\ndata:\n  value: "+blob)

		if got == "kind: Secret\ndata:\n  value: "+blob {
			t.Errorf("prefix %q: nothing in the blob was redacted:\n%s", prefix, got)
		}
		if !strings.Contains(got, redactionMarker) {
			t.Errorf("prefix %q: the embedded secret was not touched:\n%s", prefix, got)
		}
	}
}

// The quiet one, and the one that was leaking without anything unusual
// happening: a converge report is encoded to JSON and then scrubbed as text, so
// a secret holding a character JSON escapes never matched its own plaintext.
//
// The escaped body is what appears in the JSON, and it is what must go.
func TestASecretInsideAJSONReportIsRedacted(t *testing.T) {

	quoting := `pa"ss\word` + "\n" + `tail`

	report, err := json.Marshal(map[string]string{"reason": "could not authenticate with " + quoting})
	if err != nil {
		t.Fatal(err)
	}

	got := scrubbed([]string{quoting}, string(report))

	escaped := strings.Trim(mustQuote(t, quoting), `"`)
	if strings.Contains(got, escaped) {
		t.Errorf("the escaped secret survived JSON encoding:\n%s", got)
	}
	if !strings.Contains(got, redactionMarker) {
		t.Errorf("nothing was redacted:\n%s", got)
	}
}

func mustQuote(t *testing.T, value string) string {
	t.Helper()
	blob, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(blob)
}

// A tool that wraps its output at a column puts a newline through the middle of
// a token, and the literal never matches again.
func TestASecretSplitAcrossLinesIsRedacted(t *testing.T) {

	split := secret[:8] + "\n" + secret[8:]

	got := scrubbed([]string{secret}, "Authorization: Bearer "+split)

	if strings.Contains(got, secret[8:]) {
		t.Errorf("the second half of the split secret survived: %q", got)
	}
	if !strings.Contains(got, redactionMarker) {
		t.Errorf("nothing was redacted: %q", got)
	}
}

// A secret in a query string, and one hex-encoded, are two more spellings a
// command produces without anybody meaning to.
func TestUrlEncodedAndHexSpellingsAreRedacted(t *testing.T) {

	withReserved := "p@ss w0rd/value+here"

	cases := map[string]struct {
		plaintext, text string
	}{
		"query escaped": {withReserved, "curl https://api.test/?token=" + url.QueryEscape(withReserved)},
		"path escaped":  {withReserved, "GET /auth/" + url.PathEscape(withReserved)},
		"hex":           {"s3cr3t", "sha of it: 733363723374"},
	}

	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			got := scrubbed([]string{c.plaintext}, c.text)
			if got == c.text {
				t.Errorf("nothing was redacted in %q", c.text)
			}
			if !strings.Contains(got, redactionMarker) {
				t.Errorf("no marker in %q", got)
			}
		})
	}
}

// A short secret must not turn a report into redaction marks. The plaintext
// itself is still replaced whatever its length - narrowing that would be a
// regression - but its derived spellings are not, because at that length they
// match coincidence more often than they match the secret.
//
// The hex of "ab" is "6162" and its base64 is "YWI=": both are strings that
// turn up in ordinary output.
func TestAShortSecretDoesNotRedactEverything(t *testing.T) {

	got := scrubbed([]string{"ab"}, "the checksum is 6162 and the encoding is YWI= but the value ab is a secret")

	if strings.Count(got, redactionMarker) != 1 {
		t.Errorf("a two-character secret redacted %d things, want only its own literal:\n%s",
			strings.Count(got, redactionMarker), got)
	}
	if strings.Contains(got, " ab ") {
		t.Errorf("the plaintext itself was not replaced: %q", got)
	}
}

// The whitespace-tolerant form is the loosest matcher here, so it must not fire
// on a value short enough to appear in prose by accident.
//
// A secret that already carries whitespace has no unbroken spelling to
// re-break, and the pattern would be a needless second matcher.
func TestTheSplitFormIsNotBuiltForAShortSecret(t *testing.T) {

	if pattern := splitPattern("abc"); pattern != nil {
		t.Error("a three-character secret got a whitespace-tolerant pattern")
	}
	if pattern := splitPattern("-----BEGIN KEY-----\nabcdefgh\n"); pattern != nil {
		t.Error("a multi-line secret got a whitespace-tolerant pattern")
	}
	if pattern := splitPattern(strings.Repeat("a", maximumSplitLength+1)); pattern != nil {
		t.Error("an over-long secret got a pattern, which bounds nothing")
	}
	if pattern := splitPattern(secret); pattern == nil {
		t.Error("an ordinary secret got no whitespace-tolerant pattern")
	}
}

// Two secrets where one sits inside the other must both go, and the longer one
// must not be left with a tail beside a marker.
func TestOverlappingSecretsAreBothRemoved(t *testing.T) {

	got := scrubbed([]string{"password", "password-extended"}, "using password-extended here")

	if strings.Contains(got, "extended") {
		t.Errorf("the longer secret was left with a tail: %q", got)
	}
}

// Text with nothing to redact must come back byte-identical: a scrubber that
// rewrites clean output is a scrubber whose output nobody trusts.
func TestCleanTextIsUntouched(t *testing.T) {

	clean := "summary: 3 changed, 0 failed, 0 skipped, 12 unchanged\nfile./etc/motd: changed"

	if got := scrubbed([]string{secret}, clean); got != clean {
		t.Errorf("clean text was rewritten:\n%s", got)
	}
}

// An agent with nothing revealed to it has no redactor at all, and the nil case
// is the common one: most agents hold no secrets.
func TestScrubbingWithNoSecretsIsANoOp(t *testing.T) {

	var none *redactor
	if got := none.scrub("anything at all"); got != "anything at all" {
		t.Errorf("a nil redactor changed the text: %q", got)
	}
	if got := scrubbed([]string{""}, "anything at all"); got != "anything at all" {
		t.Errorf("an empty plaintext changed the text: %q", got)
	}
}

// The end-to-end seam: what Reveal remembered is what Scrub removes, per agent,
// and a secret revealed to one agent is not scrubbed from another's report -
// which would be a leak of the fact that the value exists, in the other
// direction.
//
// Tracking is bounded rather than immediate: a secret withdrawn from an agent's
// state stops being scrubbed once it has fallen out of the reveal window, not on
// the very next reveal. The converge that removes a secret is the one whose diff
// carries it, so dropping it the moment it leaves the document would leak it.
func TestScrubIsPerAgent(t *testing.T) {

	resolver := Resolver{}
	resolver.remember("agent-a", []string{secret})

	encoded := base64.StdEncoding.EncodeToString([]byte(secret))

	if got := resolver.Scrub("agent-a", "leaked "+encoded); strings.Contains(got, encoded) {
		t.Errorf("the agent that was given the secret did not have it scrubbed: %q", got)
	}
	if got := resolver.Scrub("agent-b", "leaked "+encoded); !strings.Contains(got, encoded) {
		t.Errorf("an agent that was never given the secret had text rewritten: %q", got)
	}

	for range secretGenerations {
		resolver.remember("agent-a", nil)
	}
	if got := resolver.Scrub("agent-a", "leaked "+encoded); !strings.Contains(got, encoded) {
		t.Errorf("a secret that has fallen out of the reveal window is still being scrubbed: %q", got)
	}
}

// Rotating a sealed value is the converge most likely to leak it.
//
// The dispatch reveals only the new plaintext, because that is what the agent's
// state now holds - but the diff the agent sends back is `-old / +new`. When the
// reveal replaced the tracked set rather than adding to it, no pattern covered
// the old value and it landed in tasks.report in cleartext, on precisely the
// converge that was run because that secret needed rotating.
func TestARotatedSecretIsStillScrubbed(t *testing.T) {

	const old = "old-password-that-leaked"
	const new = "new-password-just-issued"

	resolver := Resolver{}
	resolver.remember("agent-a", []string{old})
	resolver.remember("agent-a", []string{new})

	diff := "-password = " + old + "\n+password = " + new

	got := resolver.Scrub("agent-a", diff)
	if strings.Contains(got, old) {
		t.Errorf("the rotated-away secret survived the scrub and would be stored in cleartext: %q", got)
	}
	if strings.Contains(got, new) {
		t.Errorf("the newly revealed secret was not scrubbed: %q", got)
	}
}

// The window is a window, not unbounded growth: a value is tracked for
// secretGenerations reveals and then forgotten, which is what keeps the memory
// per agent flat on a fleet that rotates regularly.
func TestTheRevealWindowIsBounded(t *testing.T) {

	resolver := Resolver{}
	resolver.remember("agent-a", []string{"generation-zero-secret"})

	for i := range secretGenerations {
		resolver.remember("agent-a", []string{fmt.Sprintf("generation-%d-secret", i+1)})
	}

	if got := resolver.Scrub("agent-a", "leaked generation-zero-secret"); !strings.Contains(got, "generation-zero-secret") {
		t.Errorf("a secret %d reveals old is still tracked: %q", secretGenerations, got)
	}

	tracked := resolver.dispatched["agent-a"]
	if tracked == nil {
		t.Fatal("the agent was forgotten entirely")
	}
	if len(tracked.generations) != secretGenerations {
		t.Errorf("generations = %d, want %d: the window must not grow", len(tracked.generations), secretGenerations)
	}
}
