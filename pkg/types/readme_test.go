package types_test

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The README is a call site of the resource-kind registry.
//
// The registry exists so that adding a kind cannot be forgotten in eight places
// that each fail silently. Prose is the ninth: the README claimed "fourteen
// kinds" and listed fourteen while the registry held sixteen, which is the one
// call site a compiler cannot reach and the first one a new user reads. So it is
// gated here instead - the count and the list both, because a stale number and a
// missing kind are two different ways of being wrong and only one of them is
// visible when skimming.
//
// A kind that is added and not written up fails this test with the name of the
// kind, which is the whole point: the fix is one line of prose, and the failure
// says which line.

// numberWords covers the range a resource registry plausibly occupies. A count
// past this is a good problem and needs one more entry here.
var numberWords = map[int]string{
	10: "ten", 11: "eleven", 12: "twelve", 13: "thirteen", 14: "fourteen",
	15: "fifteen", 16: "sixteen", 17: "seventeen", 18: "eighteen",
	19: "nineteen", 20: "twenty",
}

// kindSentence is the README's claim: "konfig converges <count> kinds of
// resource: `a`, `b`, and `c`."
var kindSentence = regexp.MustCompile(`konfig converges ([a-z]+) kinds of resource: ([^.]+)\.`)

func TestReadmeCountsTheResourceKinds(t *testing.T) {

	readme, err := os.ReadFile("../../README.md")
	if err != nil {
		t.Fatalf("reading README: %v", err)
	}

	match := kindSentence.FindStringSubmatch(string(readme))
	if match == nil {
		t.Fatal("README no longer contains the 'konfig converges N kinds of resource: ...' sentence this test gates; " +
			"restore it or move the gate to wherever the list now lives")
	}

	registered := types.KindNames()

	want, ok := numberWords[len(registered)]
	if !ok {
		t.Fatalf("%d kinds registered, which numberWords does not spell; add it", len(registered))
	}
	if match[1] != want {
		t.Errorf("README says %q kinds, registry holds %d (%q)", match[1], len(registered), want)
	}

	// The listed names, in the order the sentence gives them, stripped of the
	// backticks and the "and" the prose needs and the registry does not.
	listed := []string{}
	for _, part := range strings.Split(match[2], ",") {
		name := strings.TrimSpace(part)
		name = strings.TrimPrefix(name, "and ")
		name = strings.Trim(name, "`")
		if name != "" {
			listed = append(listed, name)
		}
	}

	missing := difference(registered, listed)
	if len(missing) > 0 {
		t.Errorf("registered kinds the README does not list: %s", strings.Join(missing, ", "))
	}
	invented := difference(listed, registered)
	if len(invented) > 0 {
		t.Errorf("kinds the README lists that are not registered: %s", strings.Join(invented, ", "))
	}
}

// difference returns the entries of a that are absent from b.
func difference(a, b []string) []string {
	in := map[string]bool{}
	for _, value := range b {
		in[value] = true
	}
	out := []string{}
	for _, value := range a {
		if !in[value] {
			out = append(out, value)
		}
	}
	return out
}
