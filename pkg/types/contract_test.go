package types

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// The console used to mirror these structs by hand, and nothing failed when the
// two drifted: not the build, not go test, not tsc. That cost three bugs. The
// JSON tags were renamed without the client following (`onlyif`, `repo`, `rev`,
// `fstype`), so a guarded command rendered as unguarded and a git resource
// rendered with no repository; `regexp`/`after`/`before` and `force_reset` were
// added and never mirrored, so the state tab could not show why one
// line_in_file rewrites and another appends; and splitting a converge summary
// into changed/managed rendered "NaN applied" on every row of the fleet list.
//
// client/src/lib/api/generated.ts is generated from this package now (`make
// types`), and `make types.check` fails a build whose checked-in copy is stale.
// This test is the cheaper guard beside it: it runs in `go test ./...` with no
// node and no make, and it answers a question the staleness check cannot - not
// "is the file current" but "does the file actually describe these types". A
// hand-edit to a generated file, a type dropped from tygo.yaml's package list,
// or an exclude_files entry that swallowed more than it meant to all leave a
// stale-clean file that this catches.
//
// The check is deliberately one-way: the file may hold types the list below does
// not name, but a field the API *does* send and the console cannot name is a
// rendering bug waiting to happen.
func TestClientTypesMirrorTheAPI(t *testing.T) {

	source, err := os.ReadFile(filepath.Join("..", "..", "client", "src", "lib", "api", "generated.ts"))
	if err != nil {
		t.Fatalf("reading the generated client types (run `make types`): %v", err)
	}
	interfaces := parseInterfaces(string(source))

	// Generation keeps the names identical, which is the point: the console's own
	// aliases (a `file` block is a FileResource there, because `File` in a React
	// codebase is the DOM's) live in types.ts, not here.
	mirrors := []any{
		File{}, Package{}, Service{}, Command{}, UserAccount{}, Group{}, Cron{},
		Git{}, Archive{}, Sysctl{}, Mount{}, KernelModule{}, LineInFile{},
		BlockInFile{}, PkgRepo{}, SystemdUnit{},
		Requirement{}, Selector{}, Include{}, Profile{}, Value{}, Module{},
		ModuleParameter{},
		Step{}, Wait{}, Orchestration{}, StepResult{}, OrchestrationRun{},
		Schedule{}, ScheduleTarget{}, Reactor{},
		Task{}, Agent{}, Job{},
		// The state response itself, and the one resource kind that only appears
		// inside it. Their absence from this list is why `DesiredState.Beacons`
		// could ride the wire for as long as it did with no client field to land
		// in: the mirror caught every resource the console renders and not the
		// envelope carrying them.
		Beacon{}, Change{}, ResourceResult{}, StateReport{}, DesiredState{},
		// People and audit.
		User{}, TeamMember{}, Invitation{}, AuditEntry{}, Event{}, GitSource{},
		// The package inventory and what advisory data says about it.
		InstalledPackage{}, Vulnerability{}, VulnerabilityReport{},
		// What a host still holds that the configuration no longer declares.
		OrphanedResource{},
	}

	for _, mirror := range mirrors {
		name := reflect.TypeOf(mirror).Name()
		t.Run(name, func(t *testing.T) {
			fields, ok := interfaces[name]
			if !ok {
				t.Fatalf("the generated client types have no interface for types.%s; is it excluded in tygo.yaml?", name)
			}
			for _, tag := range jsonTags(mirror) {
				if !fields[tag] {
					t.Errorf("types.%s sends %q, and the generated %s does not have it: the console cannot render a field it cannot name",
						name, tag, name)
				}
			}
		})
	}
}

// jsonTags returns the wire names of a struct's fields, following embedded
// structs (Requisites is embedded in every resource) and skipping `json:"-"`.
func jsonTags(value any) []string {

	tags := []string{}
	structType := reflect.TypeOf(value)

	for i := 0; i < structType.NumField(); i++ {
		field := structType.Field(i)
		tag := field.Tag.Get("json")

		if field.Anonymous && tag == "" {
			tags = append(tags, jsonTags(reflect.New(field.Type).Elem().Interface())...)
			continue
		}

		name, _, _ := strings.Cut(tag, ",")
		if name == "" || name == "-" {
			continue
		}
		tags = append(tags, name)
	}

	return tags
}

var (
	// `export interface X {` and `export interface X extends Y {`, since the
	// resource interfaces inherit the shared requisites the Go structs embed.
	interfacePattern = regexp.MustCompile(`(?m)^export interface (\w+)(?: extends ([\w, ]+))? \{`)
	fieldPattern     = regexp.MustCompile(`(?m)^\s{2}(\w+)\??:`)
)

// parseInterfaces maps each `export interface` in the generated types to the
// field names it declares. Deliberately a small regexp rather than a TypeScript
// parser: the file is machine-written in one consistent style, and a check
// nobody can read is a check nobody maintains.
func parseInterfaces(source string) map[string]map[string]bool {

	interfaces := map[string]map[string]bool{}
	// interface name -> the interfaces it extends, resolved after every one is read.
	extends := map[string][]string{}

	matches := interfacePattern.FindAllStringSubmatchIndex(source, -1)
	for i, match := range matches {
		name := source[match[2]:match[3]]

		end := len(source)
		if i+1 < len(matches) {
			end = matches[i+1][0]
		}
		body := source[match[1]:end]
		if close := strings.Index(body, "\n}"); close >= 0 {
			body = body[:close]
		}

		fields := map[string]bool{}
		for _, field := range fieldPattern.FindAllStringSubmatch(body, -1) {
			fields[field[1]] = true
		}
		interfaces[name] = fields

		if match[4] >= 0 {
			extends[name] = strings.Split(source[match[4]:match[5]], ",")
		}
	}

	// A second pass, because an interface can extend one declared after it.
	for name, parents := range extends {
		for _, parent := range parents {
			for field := range interfaces[strings.TrimSpace(parent)] {
				interfaces[name][field] = true
			}
		}
	}

	return interfaces
}
