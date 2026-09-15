package config

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/zclconf/go-cty/cty"
)

// The small functions the parser is assembled from.
//
// Each is a few lines, and each sits under something with a much larger blast
// radius than its size suggests: `within` is the containment check on a path
// read out of a git repository that anyone with a pull request can influence,
// `ctyValue` decides what a document's `${...}` resolves to, and `toArgs` and
// `emptyToNil` exist purely to make a parsed manifest compare equal to the same
// manifest read back from storage - which is what stops reconcile rewriting
// every object on every sync.
//
// They are tested here rather than only through Parse because a bug in one of
// them reaches Parse as a *plausible* result. A traversal that gets past
// `within` is a document that parses fine; args that normalise differently are
// a manifest that parses fine and syncs forever.

// within is the guard against a document path climbing out of the config
// repository. The interesting inputs are not `../../etc/passwd` - which any
// implementation catches - but the ones that look like an escape and are not, and
// the ones that look contained and are not: a sibling directory sharing a name
// prefix is the classic false negative in a check written with strings.HasPrefix.
func TestWithin(t *testing.T) {

	repository := filepath.Join("/srv", "konfig")

	cases := []struct {
		name string
		path string
		want bool
	}{
		{"a document at the root", filepath.Join(repository, "profiles.hcl"), true},
		{"a document in a subdirectory", filepath.Join(repository, "profiles", "web.hcl"), true},
		{"the repository itself", repository, true},
		{
			// climbing out by one level, which is what a `../` in a manifest's
			// document path produces once joined.
			"a parent directory", filepath.Dir(repository), false,
		},
		{
			"a path climbing out and back down",
			filepath.Join(repository, "..", "elsewhere", "secrets.hcl"), false,
		},
		{
			// the false negative a prefix check invites: /srv/konfig-backup
			// starts with /srv/konfig and is not inside it.
			"a sibling sharing a name prefix",
			filepath.Join("/srv", "konfig-backup", "profiles.hcl"), false,
		},
		{
			"an unrelated absolute path", filepath.Join("/etc", "passwd"), false,
		},
		{
			// a path that climbs out and comes back to exactly the repository is
			// contained, because it *is* the repository: filepath.Rel resolves
			// the traversal rather than reading it literally.
			"a path that climbs out and returns",
			filepath.Join(repository, "..", "konfig", "profiles.hcl"), true,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := within(repository, testCase.path); got != testCase.want {
				t.Errorf("within(%q, %q) = %v, want %v", repository, testCase.path, got, testCase.want)
			}
		})
	}
}

// ctyValue is what a template variable becomes inside a document's evaluation
// context, so its shape decides whether `${value.env}` resolves or fails the
// parse. The empty-map case is the one worth pinning: an empty object still has
// to be an object, because a document that references `value.env` when the agent
// has no values must fail with "unsupported attribute" rather than with a type
// error about a string.
func TestCtyValue(t *testing.T) {

	t.Run("a string is a string", func(t *testing.T) {
		if got := ctyValue("web-1"); !got.RawEquals(cty.StringVal("web-1")) {
			t.Errorf("got %#v", got)
		}
	})

	t.Run("a bool is a bool", func(t *testing.T) {
		if got := ctyValue(true); !got.RawEquals(cty.True) {
			t.Errorf("got %#v", got)
		}
	})

	t.Run("a map is an object", func(t *testing.T) {
		got := ctyValue(map[string]string{"env": "prod"})
		if !got.Type().IsObjectType() {
			t.Fatalf("got %#v, want an object", got)
		}
		if value := got.GetAttr("env"); !value.RawEquals(cty.StringVal("prod")) {
			t.Errorf("env = %#v", value)
		}
	})

	t.Run("an empty map is an empty object", func(t *testing.T) {
		for _, empty := range []any{map[string]string{}, map[string]any{}} {
			got := ctyValue(empty)
			if !got.RawEquals(cty.EmptyObjectVal) {
				t.Errorf("%T came out as %#v, want an empty object: a document referencing an "+
					"attribute of it should fail as a missing attribute, not as a type error",
					empty, got)
			}
		}
	})

	t.Run("a nested map nests", func(t *testing.T) {
		got := ctyValue(map[string]any{"params": map[string]string{"port": "8080"}})
		port := got.GetAttr("params").GetAttr("port")
		if !port.RawEquals(cty.StringVal("8080")) {
			t.Errorf("params.port = %#v", port)
		}
	})

	t.Run("anything else is stringified rather than dropped", func(t *testing.T) {
		// a fact arriving as a number from JSON must still render. dropping it
		// (or returning a null) would fail the parse of a document that is
		// perfectly valid, on an agent whose fact collector happened to type it
		// differently.
		if got := ctyValue(8080); !got.RawEquals(cty.StringVal("8080")) {
			t.Errorf("got %#v, want the value rendered as a string", got)
		}
	})
}

// orDefault is how every "unset means this" in the parser is spelled. Only the
// empty string is unset: a literal "false", a "0" or a space are values the
// document chose.
func TestOrDefault(t *testing.T) {

	cases := []struct {
		value, fallback, want string
	}{
		{"", "file", "file"},
		{"directory", "file", "directory"},
		{" ", "file", " "},
		{"0", "file", "0"},
		{"", "", ""},
	}

	for _, testCase := range cases {
		if got := orDefault(testCase.value, testCase.fallback); got != testCase.want {
			t.Errorf("orDefault(%q, %q) = %q, want %q",
				testCase.value, testCase.fallback, got, testCase.want)
		}
	}
}

// toArgs and emptyToNil exist for one reason: a manifest parsed from HCL has to
// compare equal to the same manifest read back out of postgres, or reconcile
// sees a difference on every sync and rewrites objects that did not change -
// which is an audit trail full of changes nobody made and a converge dispatched
// for each one.
//
// The keepEmpty split is the awkward part and the reason this is pinned: a
// reactor's args round-trip through storage as `{}` while a schedule's and a
// step's round-trip as omitted, so the same absent block has to normalise to two
// different values depending on who is asking. Collapsing them would fix the
// tidiness and break the no-op detection.
func TestArgsNormaliseToTheirStoredShape(t *testing.T) {

	t.Run("absent args keep empty for a reactor", func(t *testing.T) {
		got := toArgs(nil, true)
		if got == nil || len(got) != 0 {
			t.Errorf("got %#v, want an empty map: a reactor's args come back from storage as {}", got)
		}
	})

	t.Run("absent args are nil for a schedule or a step", func(t *testing.T) {
		if got := toArgs(nil, false); got != nil {
			t.Errorf("got %#v, want nil: these round-trip as omitted", got)
		}
		if got := toArgs(map[string]string{}, false); got != nil {
			t.Errorf("an empty map came out as %#v, want nil", got)
		}
	})

	t.Run("declared args are carried either way", func(t *testing.T) {
		for _, keepEmpty := range []bool{true, false} {
			got := toArgs(map[string]string{"unit": "nginx"}, keepEmpty)
			if !reflect.DeepEqual(got, map[string]any{"unit": "nginx"}) {
				t.Errorf("keepEmpty=%v: got %#v", keepEmpty, got)
			}
		}
	})

	t.Run("an empty list normalises to nil", func(t *testing.T) {
		if got := emptyToNil([]string{}); got != nil {
			t.Errorf("got %#v, want nil", got)
		}
		if got := emptyToNil(nil); got != nil {
			t.Errorf("got %#v, want nil", got)
		}
		if got := emptyToNil([]string{"build"}); !reflect.DeepEqual(got, []string{"build"}) {
			t.Errorf("got %#v", got)
		}
	})
}

// A manifest's selector converts to an always-non-nil requirement list, which is
// the opposite normalisation to the one above and is deliberate: a selector with
// no requirements matches every agent, and that is a thing an operator declares
// on purpose, so it has to survive a round trip as an empty list rather than
// become indistinguishable from an absent selector.
func TestToSelectorAlwaysHasAList(t *testing.T) {

	empty, err := toSelector("profile \"any\"", nil)
	if err != nil {
		t.Fatalf("an empty selector was rejected: %v", err)
	}
	if empty.Requirements == nil {
		t.Error("an empty selector produced a nil requirement list")
	}
	if len(empty.Requirements) != 0 {
		t.Errorf("an empty selector produced %d requirements", len(empty.Requirements))
	}

	got, err := toSelector("profile \"any\"", []hclRequirement{
		{Fact: "os", Operator: "equals", Value: "linux"},
		{Fact: "env", Operator: "in", Values: []string{"prod", "staging"}},
	})
	if err != nil {
		t.Fatalf("a valid selector was rejected: %v", err)
	}
	want := types.Selector{Requirements: []types.Requirement{
		{Fact: "os", Operator: types.OperatorEquals, Value: "linux"},
		{Fact: "env", Operator: types.OperatorIn, Values: []string{"prod", "staging"}},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

// An include's args are the same argument again: a module included with no
// arguments has an empty map rather than a nil one, so the include compares
// equal to itself after a round trip through storage.
func TestToIncludesAlwaysHasArgs(t *testing.T) {

	if got := toIncludes(nil); got == nil || len(got) != 0 {
		t.Errorf("no includes produced %#v, want an empty list", got)
	}

	got := toIncludes([]hclManifestInclude{{Module: "nginx"}})
	if len(got) != 1 {
		t.Fatalf("got %d includes", len(got))
	}
	if got[0].Args == nil {
		t.Error("an include with no arguments has a nil args map, which does not compare equal " +
			"to the {} it comes back from storage as")
	}
}

// A module parameter's default has to stay a pointer through the conversion: it
// is the only thing that tells "no default, an include must supply this" from
// "defaults to the empty string", and the include lint refuses a missing
// argument on the strength of it.
func TestToParametersKeepsTheDefaultDistinction(t *testing.T) {

	empty := ""

	got := toParameters([]hclManifestParameter{
		{Name: "listen"},
		{Name: "root", Default: &empty},
	})

	if len(got) != 2 {
		t.Fatalf("got %d parameters", len(got))
	}
	if !got[0].Required() {
		t.Error("a parameter with no default came out as optional, so an include may omit it " +
			"and render the empty string instead of being told")
	}
	if got[1].Required() {
		t.Error("a parameter declaring `default = \"\"` came out as required")
	}
}

// CollectVariables is what lets `konfig validate` parse a document with no agent
// to render it for, so the placeholders it invents have to cover every reference
// the document makes - in nested blocks as much as at the top level, and
// whichever order two references to the same root appear in.
//
// The ordering property is the one worth having: a bare `${params}` seen before
// `${params.port}` must still end up as a map, or validation fails on a document
// that renders perfectly well in production, which teaches everyone to stop
// running validate.
func TestCollectVariablesCoversEveryReference(t *testing.T) {

	t.Run("references inside nested blocks are collected", func(t *testing.T) {
		// the requisite guards and nested blocks are where a walker that only
		// visited top-level attributes would stop.
		document := []byte(`
file "conf" {
  path    = "/etc/app.conf"
  content = "listen ${params.port}"
  only_if = "test -d /srv/${hostname}"
}
`)
		vars := CollectVariables(document)

		if _, ok := vars["hostname"].(string); !ok {
			t.Errorf("hostname = %T, want a string placeholder", vars["hostname"])
		}
		params, ok := vars["params"].(map[string]string)
		if !ok {
			t.Fatalf("params = %T, want a map", vars["params"])
		}
		if _, ok := params["port"]; !ok {
			t.Error("params.port was not collected")
		}
	})

	t.Run("a bare reference before a dotted one still becomes a map", func(t *testing.T) {
		document := []byte(`
command "a" { run = "echo ${params}" }
command "b" { run = "echo ${params.port}" }
`)
		if _, ok := CollectVariables(document)["params"].(map[string]string); !ok {
			t.Errorf("params = %T, want a map: the dotted reference has to win whichever "+
				"order the two appear in", CollectVariables(document)["params"])
		}
	})

	t.Run("a dotted reference before a bare one stays a map", func(t *testing.T) {
		document := []byte(`
command "a" { run = "echo ${params.port}" }
command "b" { run = "echo ${params}" }
`)
		if _, ok := CollectVariables(document)["params"].(map[string]string); !ok {
			t.Error("the bare reference overwrote the map, and every dotted reference " +
				"collected before it is lost")
		}
	})

	t.Run("several attributes of one root all land", func(t *testing.T) {
		document := []byte(`command "a" { run = "${value.env} ${value.region} ${value.tier}" }`)

		value, ok := CollectVariables(document)["value"].(map[string]string)
		if !ok {
			t.Fatalf("value = %T", CollectVariables(document)["value"])
		}
		for _, key := range []string{"env", "region", "tier"} {
			if _, ok := value[key]; !ok {
				t.Errorf("value.%s was not collected", key)
			}
		}
	})

	t.Run("a document that does not parse collects nothing", func(t *testing.T) {
		// validate has to survive being pointed at a half-written file; a panic
		// or a nil map here would be a crash rather than a parse error.
		for _, broken := range [][]byte{
			[]byte(`file "unterminated" {`),
			[]byte(`= = =`),
			nil,
			{},
		} {
			if vars := CollectVariables(broken); vars == nil {
				t.Errorf("CollectVariables(%q) returned a nil map", broken)
			}
		}
	})

	// the placeholders are only worth anything if the document parses with them,
	// which is the actual contract: whatever CollectVariables returns must be
	// enough for Parse.
	t.Run("the placeholders are sufficient for Parse", func(t *testing.T) {
		document := []byte(`
file "conf" {
  path    = "/etc/${hostname}.conf"
  content = "${value.env} ${params["port"]}"
  only_if = "test -d /srv/${arch}"
}
`)
		if _, err := Parse(document, CollectVariables(document)); err != nil {
			t.Fatalf("a document did not parse with its own collected variables: %v", err)
		}
	})
}
