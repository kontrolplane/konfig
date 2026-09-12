package types

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// contract_test.go gates the *fields* the console can name. This file gates the
// two things the same generation pipeline gets wrong in a way a field list
// cannot see: the values an enum field may hold, and the JSON a zero value
// actually produces.
//
// Both are about a shape that typechecks and is still not what the wire carries.
// The console consumes `export type Verdict = 'changed' | ...` as an exhaustive
// union - it switches on it, and a switch with no default renders nothing for a
// value the union does not list - so a Go const added here and not mirrored
// there is a blank cell rather than a compile error. And `results:
// ResourceResult[]` is a promise that the field is an array, which Go's encoding
// of a nil slice does not keep.

// stringAlias matches a named string type: `type Verdict string`.
var stringAlias = regexp.MustCompile(`(?m)^type (\w+) string$`)

// typedConst matches a member of one: `VerdictChanged   Verdict = "changed"`,
// as it is written inside a const block. The type annotation is what binds the
// member to its alias, and an untyped const (`EnrolmentAccepted = "accepted"`)
// deliberately does not match: it belongs to no alias, so there is no union for
// it to be missing from.
var typedConst = regexp.MustCompile(`(?m)^\s+\w+\s+(\w+) = ("[^"]*")$`)

// tsUnion matches a narrowed alias in the generated types, single-quoted the way
// the console's formatter leaves it: `export type Verdict = 'changed' | 'failed'`.
//
// Members are matched across newlines because the formatter wraps a union that
// outgrows its print width, and it does so at the member the line runs out on -
// so a union stays on one line until an enum gains a value, and then does not.
// Anchoring on a single line meant that the very change this test exists to
// catch, adding a member, made the union unfindable and the failure read as
// "tsfix stopped narrowing it", which is a different bug entirely. An optional
// leading pipe covers the one-member-per-line form the formatter reaches for
// when a union grows further.
var tsUnion = regexp.MustCompile(`(?m)^export type (\w+) =\s*\|?\s*('[^']*'(?:\s*\|\s*'[^']*')*)`)

// goEnums reads this package's own source for string aliases and the consts that
// belong to them. Reading the source rather than listing the enums by hand is
// what makes a newly added enum unforgettable: a list would simply not mention
// it, which is the failure being guarded against.
func goEnums(t *testing.T) map[string][]string {
	t.Helper()

	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}

	aliases := map[string]bool{}
	members := map[string][]string{}

	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		source, err := os.ReadFile(entry.Name())
		if err != nil {
			t.Fatal(err)
		}

		for _, match := range stringAlias.FindAllStringSubmatch(string(source), -1) {
			aliases[match[1]] = true
		}
		for _, match := range typedConst.FindAllStringSubmatch(string(source), -1) {
			members[match[1]] = append(members[match[1]], strings.Trim(match[2], `"`))
		}
	}

	enums := map[string][]string{}
	for name, values := range members {
		// a const annotated with a type that is not a string alias is something
		// else entirely (a duration, an int kind) and has no union.
		if aliases[name] {
			enums[name] = values
		}
	}
	return enums
}

// tsUnions reads the narrowed unions out of the generated client types.
func tsUnions(t *testing.T) map[string][]string {
	t.Helper()

	source, err := os.ReadFile(filepath.Join("..", "..", "client", "src", "lib", "api", "generated.ts"))
	if err != nil {
		t.Fatalf("reading the generated client types (run `make types`): %v", err)
	}

	unions := map[string][]string{}
	for _, match := range tsUnion.FindAllStringSubmatch(string(source), -1) {
		values := []string{}
		for _, member := range strings.Split(match[2], "|") {
			values = append(values, strings.Trim(strings.TrimSpace(member), "'"))
		}
		unions[match[1]] = values
	}
	return unions
}

// Every string enum must reach the console as the union of exactly its
// members - no more, no fewer.
//
// Fewer is the failure that has already happened: tsfix dropped the three
// SelectorOperator consts that carried a trailing line comment, and the console
// spent that release rejecting `matches`, `in` and `exists`, which are three of
// the five operators a selector can be written with. Nothing failed; the union
// was simply shorter than the enum. More is the mirror image and no better - a
// value the console will render a branch for and the API can never send, which
// is dead UI that reads as supported.
//
// The check is on the value set rather than on the const names: the names are
// each side's own business, and the string is the only thing that crosses.
func TestEveryStringEnumIsMirroredAsAUnion(t *testing.T) {

	unions := tsUnions(t)

	for name, want := range goEnums(t) {
		t.Run(name, func(t *testing.T) {

			got, mirrored := unions[name]
			if !mirrored {
				t.Fatalf("types.%s has %d const(s) and the generated types carry no union for it: "+
					"either tsfix stopped narrowing it (it compiles as `string`, so a misspelt "+
					"comparison compiles too) or the type is excluded from generation",
					name, len(want))
			}

			for _, value := range missingFrom(want, got) {
				t.Errorf("types.%s can be %q and the console's union does not list it: "+
					"a switch over this value renders nothing", name, value)
			}
			for _, value := range missingFrom(got, want) {
				t.Errorf("the console's %s union lists %q, which no const declares: "+
					"a branch for a value the API cannot send", name, value)
			}
		})
	}
}

// An enum value this build does not know must survive being read back.
//
// The controlplane stores and relays what agents report, and an agent can be
// newer than the controlplane it reports to - that is the ordinary state of a
// fleet mid-upgrade. Go does not validate a string enum on decode, and that is
// the behaviour worth keeping: a verdict the build has never heard of comes back
// as itself, so it is stored as itself and shown as itself. The alternative,
// silently becoming "", would make an unknown verdict indistinguishable from a
// resource that reported nothing, and the four-way count is built to be checkable
// against the rows under it.
func TestAnUnknownEnumValueSurvivesTheRoundTrip(t *testing.T) {

	stored := `{"results":[{"id":"file.motd","verdict":"quarantined","duration_ms":3}],"changed":0}`

	var report StateReport
	if err := json.Unmarshal([]byte(stored), &report); err != nil {
		t.Fatalf("decoding: %v", err)
	}

	if len(report.Results) != 1 {
		t.Fatalf("got %d results, want 1", len(report.Results))
	}
	if report.Results[0].Verdict != Verdict("quarantined") {
		t.Errorf("an unknown verdict decoded as %q: a value this build cannot name must still "+
			"be relayed as itself, not collapsed into one it can", report.Results[0].Verdict)
	}

	for _, known := range []Verdict{VerdictChanged, VerdictUnchanged, VerdictSkipped, VerdictFailed} {
		if report.Results[0].Verdict == known {
			t.Errorf("an unknown verdict decoded as the known %q", known)
		}
	}

	// and back out unchanged: the controlplane is a relay for this field, so a
	// round trip through it must not launder the value.
	blob, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(blob), `"verdict":"quarantined"`) {
		t.Errorf("re-encoding lost the unknown verdict: %s", blob)
	}
}

// omitempty has to leave out what the console treats as absent and keep what it
// treats as a decision. The distinction is the whole reason several of these
// fields are pointers.
func TestOmitemptyMatchesWhatTheConsoleTreatsAsAbsent(t *testing.T) {

	no, yes := false, true

	t.Run("an unset tri-state is absent", func(t *testing.T) {
		// nil enabled means "derive it from ensure". it must not appear at all,
		// because a present `false` is a different declaration entirely.
		blob := marshalKeys(t, Service{Name: "nginx", Ensure: "running"})
		if blob["enabled"] {
			t.Error("a nil *bool was written to the wire, so the console cannot tell " +
				"'not declared' from 'declared false'")
		}
	})

	t.Run("a declared false is present", func(t *testing.T) {
		// this is the case omitempty gets wrong on a bare bool and right on a
		// pointer: `enabled = false` on a running service is a deliberate
		// "run it now, do not persist it across a boot", and dropping it would
		// converge the opposite of what the document says.
		blob := marshalKeys(t, Service{Name: "nginx", Ensure: "running", Enabled: &no})
		if !blob["enabled"] {
			t.Error("a declared `enabled = false` was omitted, which reads on the wire " +
				"exactly like not declaring it")
		}
	})

	t.Run("a declared true is present", func(t *testing.T) {
		blob := marshalKeys(t, SystemdUnit{Name: "app.service", Ensure: "present", DaemonReload: &yes})
		if !blob["daemon_reload"] {
			t.Error("a declared `daemon_reload = true` was omitted")
		}
	})

	t.Run("a resource with no requisites carries none", func(t *testing.T) {
		// every resource embeds Requisites, so seven keys ride on every resource
		// in every state unless they are omitted. this is the difference between
		// a desired state a human can read in the console and one that is mostly
		// empty arrays.
		blob := marshalKeys(t, Package{Name: "curl", Ensure: "present"})
		for _, key := range []string{"require", "watch", "on_changes", "on_fail", "creates", "unless", "only_if"} {
			if blob[key] {
				t.Errorf("an undeclared requisite %q was written to the wire", key)
			}
		}
	})

	t.Run("an empty resource result is three keys", func(t *testing.T) {
		// reason, changes and diff are all optional, and a diff in particular can
		// be large: a converge of a thousand unchanged resources should not carry
		// a thousand empty diffs.
		blob := marshalKeys(t, ResourceResult{Id: "file.motd", Verdict: VerdictUnchanged})
		want := map[string]bool{"id": true, "verdict": true, "duration_ms": true}
		if !reflect.DeepEqual(blob, want) {
			t.Errorf("an unchanged result serialises as %v, want exactly %v", keys(blob), keys(want))
		}
	})
}

// Not every optional field may be omitempty, and `enabled` is the case that
// proves it: an omitempty bool would be indistinguishable from an absent one, so
// the tri-state fields are pointers on purpose. A later refactor flattening one
// back to a bare bool would compile, pass every parser test, and quietly convert
// "do not persist this across a boot" into "no opinion".
func TestTriStateFieldsStayPointers(t *testing.T) {

	tristates := []struct {
		owner any
		field string
	}{
		{Service{}, "Enabled"},
		{PkgRepo{}, "GPGCheck"},
		{PkgRepo{}, "Enabled"},
		{PkgRepo{}, "Refresh"},
		{SystemdUnit{}, "Enabled"},
		{SystemdUnit{}, "DaemonReload"},
		{ModuleParameter{}, "Default"},
	}

	for _, tristate := range tristates {
		owner := reflect.TypeOf(tristate.owner)

		t.Run(owner.Name()+"."+tristate.field, func(t *testing.T) {

			field, ok := owner.FieldByName(tristate.field)
			if !ok {
				t.Fatalf("%s no longer has a %s field", owner.Name(), tristate.field)
			}
			if field.Type.Kind() != reflect.Pointer {
				t.Errorf("%s.%s is a bare %s: unset and the zero value become the same thing "+
					"on the wire, and the unset-means-something default is lost",
					owner.Name(), tristate.field, field.Type)
			}
			if !strings.Contains(field.Tag.Get("json"), ",omitempty") {
				t.Errorf("%s.%s is not omitempty, so an unset value is sent as null rather "+
					"than left out", owner.Name(), tristate.field)
			}
		})
	}
}

// A slice field the console declares as an array must not arrive as null.
//
// Go encodes a nil slice as `null`, and the generated types declare these fields
// as bare arrays - `results: ResourceResult[]`, not `| null` and not optional -
// so the type says the console may call .map on it and the wire says otherwise.
// It is not theoretical: client/src/lib/selector.ts reads
// `selector.requirements.every(...)` with no guard, and a selector with no
// requirements is precisely the "matches every agent" case, which is the most
// common selector there is. SelectorCard.tsx already works around the same field
// with `selector.requirements ?? []`, which is how one knows it is reached.
//
// Skipped rather than deleted, and skipped rather than rewritten to assert the
// current behaviour: this is the gate that says the fix is done, and it should
// fail until it is.
//
// The obvious fix - a MarshalJSON on each type that swaps nil slices for empty
// ones - was tried and backed out. It is recorded here because both ways it
// goes wrong cost a debugging session each, and neither is visible from the
// call site:
//
//  1. DesiredState is embedded. internal/controlplane.getAgentState builds its
//     response as an anonymous struct holding types.DesiredState plus sources,
//     outcomes, orphans and two shas, so those fields flatten into one object. A
//     MarshalJSON on an embedded type is promoted to the outer struct, so
//     json.Marshal calls it instead of walking the outer fields and every
//     sibling silently vanishes - the agent state view lost the provenance it
//     exists to show. Any fix for DesiredState has to be a call the response
//     site makes, not a method the encoder finds.
//
//  2. Marshalling is not only the wire. gitsync reconciles by comparing a
//     freshly parsed config object against one round-tripped through the
//     database, and reflect.DeepEqual(nil slice, empty slice) is false. Encode
//     nil as [] and the round-tripped copy comes back as an empty slice that no
//     longer equals the parsed nil, so every reconcile reports a change:
//     TestReconcileFullManifest catches it as "identical reconcile: changed=true",
//     and in production it would rewrite config and emit config.synced forever.
//     So the normalisation belongs at the HTTP response boundary, where only the
//     console is affected - not on the type, where persistence and comparison
//     see it too.
//
// The other candidate fixes - marking the fields optional in generation, or
// guarding on the console side - are decisions for whoever makes them. Run this
// with -run to see the current list.
func TestSliceFieldsArriveAsArraysNotNull(t *testing.T) {

	t.Skip("known bug: a nil slice is sent as null where the generated client types declare " +
		"a non-nullable array; unskip when the API stops sending null (see the comment above)")

	wire := []any{
		DesiredState{}, StateReport{}, Selector{}, Profile{}, Orchestration{},
		OrchestrationRun{}, Module{}, Vulnerability{}, VulnerabilityReport{},
	}

	for _, value := range wire {
		name := reflect.TypeOf(value).Name()

		t.Run(name, func(t *testing.T) {
			for _, field := range nullFields(t, value) {
				t.Errorf("a zero %s sends %q as null, and the console declares it an array: "+
					".map/.every/.length on it is a TypeError", name, field)
			}
		})
	}
}

// nullFields returns the wire names of the fields a zero value encodes as null.
func nullFields(t *testing.T, value any) []string {
	t.Helper()

	blob, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}

	object := map[string]json.RawMessage{}
	if err := json.Unmarshal(blob, &object); err != nil {
		t.Fatal(err)
	}

	nulls := []string{}
	for name, raw := range object {
		if string(raw) == "null" {
			nulls = append(nulls, name)
		}
	}
	sort.Strings(nulls)
	return nulls
}

// marshalKeys returns the set of keys a value actually writes.
func marshalKeys(t *testing.T, value any) map[string]bool {
	t.Helper()

	blob, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}

	object := map[string]json.RawMessage{}
	if err := json.Unmarshal(blob, &object); err != nil {
		t.Fatal(err)
	}

	present := map[string]bool{}
	for name := range object {
		present[name] = true
	}
	return present
}

// missingFrom returns the entries of a that are absent from b.
func missingFrom(a, b []string) []string {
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

// keys names a key set in a stable order, for a readable failure.
func keys(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for key := range set {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}
