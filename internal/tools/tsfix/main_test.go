package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// readGenerated returns the console's checked-in generated types, the one file
// tsfix is ever pointed at.
func readGenerated(t *testing.T) string {
	t.Helper()

	source, err := os.ReadFile(filepath.Join("..", "..", "..", "client", "src", "lib", "api", "generated.ts"))
	if err != nil {
		t.Fatalf("reading the generated client types (run `make types`): %v", err)
	}
	return string(source)
}

// tsfix is the last thing to touch the file the console typechecks against, and
// it edits that file with four regular expressions. That is a deliberate trade -
// tygo's output is machine-written in one style, and a TypeScript parser here
// would be a second thing to maintain - but it means the failure mode is silence:
// a pattern that stops matching does not error, it declines to rewrite, and the
// console gets `= string` where it expected a union, or a `Requisites:` property
// where it expected extension. Both compile. Neither is what the API sends.
//
// It has happened once already, and the comment on constPattern records it:
// SelectorOperator came out of here as `"equals" | "not_equals"` because the
// three operators whose consts carried a trailing line comment did not match an
// anchored `;$`. Nothing failed. The console simply stopped accepting three of
// the five operators an operator can write in a selector.
//
// So the tests below are mostly about what tsfix must *not* touch, and about the
// spellings tygo legitimately emits that a tightened pattern would drop. A case
// that only proves the happy path would not have caught the bug that motivated
// the package.

// TestNarrowEnums covers the alias rewrite: which aliases become unions, in what
// order, and which are left as `string` on purpose.
func TestNarrowEnums(t *testing.T) {

	cases := []struct {
		name    string
		source  string
		want    string
		count   int
		comment string
	}{
		{
			name: "alias with consts becomes their union",
			source: "export type Verdict = string;\n" +
				`export const VerdictChanged: Verdict = "changed";` + "\n" +
				`export const VerdictFailed: Verdict = "failed";` + "\n",
			want:  `export type Verdict = "changed" | "failed";`,
			count: 1,
		},
		{
			// a Go const carrying a line comment renders it after the semicolon.
			// this is the case that shipped broken: an anchored `;$` skipped
			// exactly these, so an enum whose members are documented - which is
			// the enum most worth documenting - narrowed to the undocumented half.
			name: "a const with a trailing comment is still a member",
			source: "export type SelectorOperator = string;\n" +
				`export const OperatorEquals: SelectorOperator = "equals";` + "\n" +
				`export const OperatorMatches: SelectorOperator = "matches"; // glob` + "\n",
			want:  `export type SelectorOperator = "equals" | "matches";`,
			count: 1,
		},
		{
			// a named string type with no consts is a free-form string (an id, a
			// document path). narrowing it to `never` or to a one-member union
			// would reject values the API really sends.
			name:   "an alias with no consts stays string",
			source: "export type AgentId = string;\n",
			want:   "export type AgentId = string;",
			count:  0,
		},
		{
			// two Go consts may legitimately name the same value (an alias kept
			// for compatibility). `"a" | "a"` is valid TypeScript and pure noise.
			name: "duplicate values collapse",
			source: "export type Status = string;\n" +
				`export const StatusOk: Status = "ok";` + "\n" +
				`export const StatusFine: Status = "ok";` + "\n" +
				`export const StatusBad: Status = "bad";` + "\n",
			want:  `export type Status = "ok" | "bad";`,
			count: 1,
		},
		{
			// declaration order, not map order: the union is read by humans in
			// review, and a set that reshuffles on every regeneration makes every
			// `make types` a diff.
			name: "members keep declaration order",
			source: "export type Phase = string;\n" +
				`export const PhaseC: Phase = "c";` + "\n" +
				`export const PhaseA: Phase = "a";` + "\n" +
				`export const PhaseB: Phase = "b";` + "\n",
			want:  `export type Phase = "c" | "a" | "b";`,
			count: 1,
		},
		{
			// consts belonging to another alias must not leak in. they are told
			// apart only by the type annotation, which is the one thing linking a
			// member to its alias.
			name: "consts of another alias are not borrowed",
			source: "export type A = string;\n" +
				"export type B = string;\n" +
				`export const AOne: A = "one";` + "\n" +
				`export const BTwo: B = "two";` + "\n",
			want:  `export type A = "one";`,
			count: 2,
		},
		{
			// an alias to something other than string is a type mapping (uuid,
			// time), not an enum, and has no const block to narrow it with.
			name:   "a non-string alias is untouched",
			source: "export type Timestamp = number;\n",
			want:   "export type Timestamp = number;",
			count:  0,
		},
		{
			// escaped quotes inside a value must not end the match early: the
			// member is the whole literal or the union is wrong in a way that
			// still compiles.
			name: "a value containing an escaped quote survives",
			source: "export type Quoted = string;\n" +
				`export const QuotedOne: Quoted = "a\"b";` + "\n",
			want:  `export type Quoted = "a\"b";`,
			count: 1,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			got, narrowed := narrowEnums(testCase.source)

			if !strings.Contains(got, testCase.want) {
				t.Errorf("narrowEnums did not produce %q:\n%s", testCase.want, got)
			}
			if narrowed != testCase.count {
				t.Errorf("narrowed %d alias(es), want %d", narrowed, testCase.count)
			}
		})
	}
}

// A run over already-narrowed output must be a no-op. `make types` regenerates
// from scratch, but nothing enforces that, and a tsfix that narrowed a union
// again would produce `export type X = ""a" | "b"" ...` - garbage that fails the
// console's build rather than this one.
func TestNarrowEnumsIsIdempotent(t *testing.T) {

	source := "export type Verdict = string;\n" +
		`export const VerdictChanged: Verdict = "changed";` + "\n"

	once, _ := narrowEnums(source)
	twice, narrowed := narrowEnums(once)

	if twice != once {
		t.Errorf("a second pass changed the output:\n%s\n---\n%s", once, twice)
	}
	if narrowed != 0 {
		t.Errorf("a second pass narrowed %d alias(es), want 0", narrowed)
	}
}

// TestFlattenEmbedded covers the embedded-struct rewrite. The property that
// matters is not "it extends" but "it extends and only ever for an embedded
// struct": a false positive silently deletes an ordinary field from the wire
// contract, which is a worse outcome than not rewriting at all.
func TestFlattenEmbedded(t *testing.T) {

	cases := []struct {
		name    string
		source  string
		want    []string
		absent  []string
		count   int
		comment string
	}{
		{
			name: "an embedded struct becomes extension",
			source: "export interface File {\n" +
				"  name: string;\n" +
				"  Requisites: Requisites;\n" +
				"}\n",
			want:   []string{"export interface File extends Requisites {", "  name: string;"},
			absent: []string{"Requisites: Requisites;"},
			count:  1,
		},
		{
			// Go allows more than one embedded struct, and TypeScript allows more
			// than one parent. Appending rather than replacing is what keeps the
			// second from evicting the first.
			//
			// They come out in reverse declaration order because the walk runs
			// backwards, which is harmless - extension is a set, and no two
			// embedded structs in pkg/types share a field name - but it is pinned
			// so that a change to the order is a deliberate one rather than a
			// surprise in a regenerated diff.
			name: "two embedded structs extend both",
			source: "export interface Both {\n" +
				"  A: A;\n" +
				"  B: B;\n" +
				"}\n",
			want:  []string{"export interface Both extends B, A {"},
			count: 2,
		},
		{
			// a *tagged* field renders under its json name, lower case by
			// convention. requiring an upper-case first letter is what keeps an
			// ordinary `name: Name` field - a field whose type happens to share
			// its name - from being deleted.
			name: "a lower-case property of a matching type is not an embed",
			source: "export interface Value {\n" +
				"  selector: Selector;\n" +
				"}\n",
			want:  []string{"  selector: Selector;"},
			count: 0,
		},
		{
			// the marker is name == type. an upper-case property of a different
			// type is a field, and deleting it would drop it from the contract.
			name: "an upper-case property of a different type is not an embed",
			source: "export interface Thing {\n" +
				"  Owner: User;\n" +
				"}\n",
			want:  []string{"  Owner: User;"},
			count: 0,
		},
		{
			// an optional property is a pointer field, never an embedded struct:
			// Go flattens embedding unconditionally, so the `?` is proof this is
			// something else.
			name: "an optional property is not an embed",
			source: "export interface Thing {\n" +
				"  Wait?: Wait;\n" +
				"}\n",
			want:  []string{"  Wait?: Wait;"},
			count: 0,
		},
		{
			// each property is traced up to its own declaration, so the second
			// interface's embed must not land on the first one's head.
			name: "the extension lands on the containing interface",
			source: "export interface First {\n" +
				"  name: string;\n" +
				"}\n" +
				"export interface Second {\n" +
				"  Requisites: Requisites;\n" +
				"}\n",
			want:   []string{"export interface First {", "export interface Second extends Requisites {"},
			absent: []string{"export interface First extends"},
			count:  1,
		},
		{
			// an interface left with no properties at all is legal and correct:
			// the Go struct really is nothing but its embedding.
			name: "an interface of nothing but an embed is left empty",
			source: "export interface Alias {\n" +
				"  Requisites: Requisites;\n" +
				"}\n",
			want:  []string{"export interface Alias extends Requisites {", "}"},
			count: 1,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			got, flattened := flattenEmbedded(testCase.source)

			for _, want := range testCase.want {
				if !strings.Contains(got, want) {
					t.Errorf("output does not contain %q:\n%s", want, got)
				}
			}
			for _, absent := range testCase.absent {
				if strings.Contains(got, absent) {
					t.Errorf("output still contains %q:\n%s", absent, got)
				}
			}
			if flattened != testCase.count {
				t.Errorf("flattened %d embed(s), want %d", flattened, testCase.count)
			}
		})
	}
}

// The walk runs backwards so that removing a line cannot shift an index still to
// be visited. With several interfaces each carrying an embed, a forward walk
// would skip every second one - and skipping is silent, so the check is that
// every interface came out extended, not just the first.
func TestFlattenEmbeddedHandlesManyInterfaces(t *testing.T) {

	var source strings.Builder
	for _, name := range []string{"File", "Package", "Service", "Command", "Cron"} {
		source.WriteString("export interface " + name + " {\n")
		source.WriteString("  name: string;\n")
		source.WriteString("  Requisites: Requisites;\n")
		source.WriteString("}\n")
	}

	got, flattened := flattenEmbedded(source.String())

	if flattened != 5 {
		t.Errorf("flattened %d of 5 embeds", flattened)
	}
	for _, name := range []string{"File", "Package", "Service", "Command", "Cron"} {
		if !strings.Contains(got, "export interface "+name+" extends Requisites {") {
			t.Errorf("%s was not extended:\n%s", name, got)
		}
	}
	if strings.Contains(got, "Requisites: Requisites;") {
		t.Errorf("an embedded property survived:\n%s", got)
	}
}

// A second run must not extend an interface twice. Extension is idempotent in
// TypeScript's eyes only because the property is gone: if a pass ever left the
// property behind while adding the parent, the next one would emit
// `extends Requisites, Requisites`, which does not compile.
func TestFlattenEmbeddedIsIdempotent(t *testing.T) {

	source := "export interface File {\n  name: string;\n  Requisites: Requisites;\n}\n"

	once, _ := flattenEmbedded(source)
	twice, flattened := flattenEmbedded(once)

	if twice != once {
		t.Errorf("a second pass changed the output:\n%s\n---\n%s", once, twice)
	}
	if flattened != 0 {
		t.Errorf("a second pass flattened %d embed(s), want 0", flattened)
	}
}

// fix runs both corrections over one file, and they have to compose: narrowing
// rewrites alias lines, flattening rewrites declaration lines and deletes
// property lines. Neither may disturb the other's input, and nothing outside
// what they claim - comments, imports, ordinary fields - may move at all.
func TestFixAppliesBothAndLeavesEverythingElseAlone(t *testing.T) {

	source := "/* eslint-disable */\n" +
		"// Code generated from pkg/types. DO NOT EDIT.\n" +
		"\n" +
		"export type Verdict = string;\n" +
		`export const VerdictChanged: Verdict = "changed";` + "\n" +
		`export const VerdictFailed: Verdict = "failed";` + "\n" +
		"\n" +
		"export type DocumentPath = string;\n" +
		"\n" +
		"export interface File {\n" +
		"  name: string;\n" +
		"  path: string;\n" +
		"  Requisites: Requisites;\n" +
		"}\n" +
		"\n" +
		"export interface ResourceResult {\n" +
		"  id: string;\n" +
		"  verdict: Verdict;\n" +
		"}\n"

	got, unions, embeds := fix(source)

	if unions != 1 {
		t.Errorf("narrowed %d union(s), want 1", unions)
	}
	if embeds != 1 {
		t.Errorf("flattened %d embed(s), want 1", embeds)
	}

	for _, want := range []string{
		`export type Verdict = "changed" | "failed";`,
		"export interface File extends Requisites {",
		"export type DocumentPath = string;",
		"/* eslint-disable */",
		"// Code generated from pkg/types. DO NOT EDIT.",
		"  name: string;",
		"  path: string;",
		"  verdict: Verdict;",
		`export const VerdictChanged: Verdict = "changed";`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("output does not contain %q:\n%s", want, got)
		}
	}

	// the consts stay: they are the readable way to name one member, and the
	// console imports them.
	if strings.Count(got, "export const Verdict") != 2 {
		t.Errorf("the enum consts were not preserved:\n%s", got)
	}
}

// The real generated file is the only input tsfix ever runs on, so it is worth
// asserting the checked-in one is in the post-fix shape: no `= string` alias
// that has consts, and no surviving embedded property. This catches a tsfix that
// silently stopped matching just as well as it catches a `make types` run that
// forgot to invoke it - which are the same failure from the console's side.
func TestTheCheckedInOutputIsAlreadyFixed(t *testing.T) {

	generated := readGenerated(t)

	fixed, unions, embeds := fix(generated)

	if unions != 0 {
		t.Errorf("the checked-in generated types still hold %d un-narrowed string enum(s): "+
			"a misspelt comparison against one of them compiles in the console", unions)
	}
	if embeds != 0 {
		t.Errorf("the checked-in generated types still hold %d embedded-struct propert(ies): "+
			"the API flattens those fields, so every resource literal in the console fails "+
			"to typecheck for want of a key that is not on the wire", embeds)
	}
	if fixed != generated {
		t.Error("running tsfix over the checked-in generated types changed them; run `make types`")
	}

	// The three assertions above are all "found nothing to do", which is also
	// what a tsfix whose patterns match nothing at all reports - and that was
	// true for years: prettier reformats the checked-in file under
	// `semi: false, singleQuote: true`, and every pattern was anchored on `;$`
	// with double quotes, so this test passed by being unable to read its own
	// input. These two look for the marks a *successful* run leaves, so the test
	// fails if the file was never fixed rather than silently agreeing with it.
	if !strings.Contains(generated, "extends Requisites") {
		t.Error("the checked-in generated types hold no `extends Requisites`: " +
			"tsfix cannot have flattened anything, so either it did not run or " +
			"its patterns no longer match what tygo emits")
	}
	if !strings.Contains(generated, "export type AgentStatus = 'online'") {
		t.Error("AgentStatus is not a narrowed union in the checked-in generated types: " +
			"tsfix cannot have narrowed anything, so either it did not run or " +
			"its patterns no longer match what tygo emits")
	}
}
