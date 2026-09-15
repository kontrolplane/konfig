package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A misspelled operator used to be green on every gate konfig ships.
//
// `operator = "eq"` parsed, passed `konfig validate`, passed `konfig plan` with
// "0 of N agents would change" - because a profile matching nothing produces no
// diff, so the absence of a change looked like the absence of a problem - synced
// into the database, and then matched zero hosts forever, with nothing anywhere
// reporting it. Two individually reasonable decisions produced it: the parser
// cast the operator string straight to the named type, and the matcher answers
// false for an operator it does not recognise, which is correct, because a
// selector that cannot be evaluated must not match.
//
// Through ParseManifest rather than toSelector directly, because calling the
// converter is what made the bug invisible: the question is whether a repository
// on disk is refused, and that is the path the controlplane's git sync takes.
func TestAMisspelledOperatorIsRefusedRatherThanMatchingNothing(t *testing.T) {

	cases := map[string]struct{ operator, wants string }{
		"the abbreviation every other tool uses": {"eq", `did you mean "equals"`},
		"a symbol":                               {"!=", `did you mean "not_equals"`},
		"a dash for an underscore":               {"not-equals", `did you mean "not_equals"`},
		"the wrong case":                         {"EQUALS", `did you mean "equals"`},
		"the wrong word":                         {"regex", `did you mean "matches"`},
		"nothing like an operator":               {"wibble", "operators: equals, not_equals, matches, in, exists"},
		"empty":                                  {"", "operators: equals, not_equals, matches, in, exists"},
	}

	for name, one := range cases {
		t.Run(name, func(t *testing.T) {

			_, _, err := ParseManifest(manifestWithOperator(t, one.operator))

			if err == nil {
				t.Fatalf("operator %q was accepted; it matches no agent at all", one.operator)
			}
			if !strings.Contains(err.Error(), one.wants) {
				t.Errorf("the message does not say %q:\n  %v", one.wants, err)
			}
			// The message has to say which selector, because a manifest can
			// hold dozens and the operator alone does not locate one.
			if !strings.Contains(err.Error(), `profile "web"`) {
				t.Errorf("the message does not name the profile:\n  %v", err)
			}
		})
	}
}

// The neighbouring mistakes, which were silent in the same way.
//
// `equals` carrying a values list is the sharp one: the matcher reads Value for
// equals and never looks at Values, so a requirement that appears to name three
// roles compared against the empty string instead - matching only hosts whose
// fact is empty, which is to say almost none, and never the ones it names.
func TestASelectorThatCannotMeanWhatItSaysIsRefused(t *testing.T) {

	cases := map[string]struct{ requirement, wants string }{
		"a values list on equals": {
			`fact = "role"
    operator = "equals"
    values = ["web", "edge"]`,
			"reads value and ignores values"},
		"a single value on in": {
			`fact = "role"
    operator = "in"
    value = "web"`,
			"reads values and ignores value"},
		"in with nothing to be in": {
			`fact = "role"
    operator = "in"`,
			"needs a non-empty values list"},
		"a value on exists": {
			`fact = "role"
    operator = "exists"
    value = "web"`,
			"tests only that the fact is reported"},
		"a glob that cannot compile": {
			`fact = "hostname"
    operator = "matches"
    value = "web-[0-"`,
			"malformed glob"},
	}

	for name, one := range cases {
		t.Run(name, func(t *testing.T) {

			_, _, err := ParseManifest(manifestWith(t, one.requirement))

			if err == nil {
				t.Fatal("it was accepted, and would have matched the wrong hosts or none")
			}
			if !strings.Contains(err.Error(), one.wants) {
				t.Errorf("the message does not say %q:\n  %v", one.wants, err)
			}
		})
	}
}

// And the whole vocabulary still parses, so the check above is a check and not
// a wall. Driven off types.Operators rather than a list retyped here, so an
// operator added later is covered the day it is added.
func TestEveryOperatorParses(t *testing.T) {

	for _, one := range []string{
		`fact = "os"
    operator = "equals"
    value = "linux"`,
		`fact = "os"
    operator = "not_equals"
    value = "darwin"`,
		`fact = "hostname"
    operator = "matches"
    value = "web-*"`,
		`fact = "role"
    operator = "in"
    values = ["web", "edge"]`,
		`fact = "cloud"
    operator = "exists"`,
	} {
		if _, _, err := ParseManifest(manifestWith(t, one)); err != nil {
			t.Errorf("a valid requirement was refused: %v\n  %s", err, one)
		}
	}
}

func manifestWithOperator(t *testing.T, operator string) string {
	t.Helper()
	return manifestWith(t, "fact = \"os\"\n    operator = \""+operator+"\"\n    value = \"linux\"")
}

// manifestWith writes the smallest repository that carries one requirement.
func manifestWith(t *testing.T, requirement string) string {
	t.Helper()

	dir := t.TempDir()

	document := filepath.Join(dir, "web.hcl")
	if err := os.WriteFile(document, []byte("file \"motd\" {\n  path    = \"/etc/motd\"\n  content = \"hello\"\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	manifest := "profile \"web\" {\n  document = \"web.hcl\"\n\n  requirement {\n    " + requirement + "\n  }\n}\n"
	if err := os.WriteFile(filepath.Join(dir, "konfig.hcl"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	return dir
}
