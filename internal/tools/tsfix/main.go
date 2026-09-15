// Command tsfix corrects two things tygo renders faithfully but wrongly for a
// wire contract.
//
// # String enums
//
// A Go string enum is a named string type plus a const block:
//
//	type AgentStatus string
//	const ( AgentStatusOnline AgentStatus = "online"; ... )
//
// tygo renders that as `export type AgentStatus = string` with the values as
// consts beside it. That is faithful but weaker than what the hand-maintained
// types.ts had, and weaker in exactly the way that matters: with `= string`, a
// misspelt `status === "onlien"` compiles. Generating the types was meant to
// make the wire contract a build-time question, so handing back a compile error
// the old file caught would be a bad trade. Each alias that has consts becomes
// the union of their values; the consts stay, as the readable way to name one.
//
// # Embedded structs
//
// Go flattens an embedded struct with no json tag into the parent object, so a
// `file` resource serialises its Requisites fields (require, watch, on_changes)
// as its own. tygo renders the embedding as a nested required property instead:
//
//	export interface File { ...; Requisites: Requisites; }
//
// which describes a shape the API never sends, and makes every resource literal
// in the console fail to typecheck for want of a key that does not exist on the
// wire. TypeScript already has the right spelling for "these fields, plus
// those": interface extension. Each `X: X;` line - tygo's unambiguous marker for
// an embedded struct, since a *tagged* field of the same type would render under
// its json name in lower case - becomes `extends X` on the declaration.
package main

import (
	"fmt"
	"os"
	"regexp"
	"strings"
)

// The patterns below tolerate a missing semicolon and either quote style,
// because tsfix has two inputs, not one. `make types` hands it tygo's raw output
// (double quotes, semicolons), but internal/tools/tsfix's own test runs fix()
// over the *checked-in* file, which prettier has since reformatted under
// `semi: false, singleQuote: true`. Anchoring on `;$` and `"` meant every
// pattern missed that file entirely, so TestTheCheckedInOutputIsAlreadyFixed
// reported "0 un-narrowed, 0 surviving" for any input at all - including a file
// where every enum was still `= string`. The one test guarding against a tsfix
// that silently stopped matching could not observe whether it matched.

// aliasPattern matches a tygo string-type alias: `export type X = string;`.
var aliasPattern = regexp.MustCompile(`(?m)^export type (\w+) = string;?$`)

// constPattern matches a tygo enum member. The trailing group is deliberate: a
// Go const carrying a line comment renders it after the semicolon, and an
// anchored `;$` silently skipped exactly those - which is how SelectorOperator
// first came out of here as `"equals" | "not_equals"`, quietly dropping the
// three operators whose consts happened to be commented. The value is captured
// with its quotes and re-emitted as-is, so the union comes out in whichever
// style the input used and prettier has nothing left to normalise.
var constPattern = regexp.MustCompile(`(?m)^export const \w+: (\w+) = ('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*");?.*$`)

// embeddedPattern matches tygo's rendering of an embedded struct: a property
// whose name is exactly its type. A tagged field renders under its json name,
// which is lower case by convention, so requiring the two to match (checked in
// code, since RE2 has no backreferences) and to start upper case keeps this off
// ordinary fields.
var embeddedPattern = regexp.MustCompile(`^  ([A-Z]\w*): ([A-Z]\w*);?$`)

// declPattern finds the interface declaration a line belongs to.
var declPattern = regexp.MustCompile(`(?m)^export interface (\w+)( extends [\w, ]+)? \{$`)

func main() {

	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: tsfix <generated.ts>")
		os.Exit(2)
	}
	path := os.Args[1]

	source, err := os.ReadFile(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	fixed, unions, embeds := fix(string(source))

	if err := os.WriteFile(path, []byte(fixed), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	fmt.Printf("tsfix: %s - narrowed %d string enum(s), flattened %d embedded struct(s)\n", path, unions, embeds)
}

// fix applies both corrections, returning the result and how many of each it made.
func fix(source string) (string, int, int) {
	source, unions := narrowEnums(source)
	source, embeds := flattenEmbedded(source)
	return source, unions, embeds
}

// narrowEnums rewrites every `type X = string` that has members into a union of
// them.
//
// Collect each alias's members in declaration order, deduplicated: two Go
// consts can legitimately share a value, and `"a" | "a"` is noise. A named
// string type with no consts is a free-form string (a resource id, a
// document path), not an enum. Leaving it as `string` is correct.
func narrowEnums(source string) (string, int) {

	members := map[string][]string{}
	seen := map[string]map[string]bool{}

	for _, match := range constPattern.FindAllStringSubmatch(source, -1) {
		name, value := match[1], match[2]
		if seen[name] == nil {
			seen[name] = map[string]bool{}
		}
		if seen[name][value] {
			continue
		}
		seen[name][value] = true
		members[name] = append(members[name], value)
	}

	narrowed := 0
	result := aliasPattern.ReplaceAllStringFunc(source, func(line string) string {

		name := aliasPattern.FindStringSubmatch(line)[1]

		values := members[name]
		if len(values) == 0 {
			return line
		}

		narrowed++
		return fmt.Sprintf("export type %s = %s;", name, strings.Join(values, " | "))
	})

	return result, narrowed
}

// flattenEmbedded turns each embedded-struct property into interface extension
// on the declaration that contains it.
// The walk runs backwards, so a removal cannot shift an index still to be
// visited, and each property is traced up to the declaration it sits in -
// leaving the interface without finding a head means there is nothing to
// extend. A second embedded struct in the same type extends both.
func flattenEmbedded(source string) (string, int) {

	lines := strings.Split(source, "\n")

	flattened := 0
	for i := len(lines) - 1; i >= 0; i-- {

		match := embeddedPattern.FindStringSubmatch(lines[i])
		if match == nil || match[1] != match[2] {
			continue
		}
		embedded := match[1]

		declaration := -1
		for j := i - 1; j >= 0; j-- {
			if strings.HasPrefix(lines[j], "}") {
				break
			}
			if declPattern.MatchString(lines[j]) {
				declaration = j
				break
			}
		}
		if declaration < 0 {
			continue
		}

		parts := declPattern.FindStringSubmatch(lines[declaration])
		name, existing := parts[1], parts[2]

		if existing == "" {
			lines[declaration] = fmt.Sprintf("export interface %s extends %s {", name, embedded)
		} else {
			lines[declaration] = fmt.Sprintf("export interface %s%s, %s {", name, existing, embedded)
		}

		lines = append(lines[:i], lines[i+1:]...)
		flattened++
	}

	return strings.Join(lines, "\n"), flattened
}
