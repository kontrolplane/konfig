package types

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// The console mirrors these structs by hand in client/src/lib/api/types.ts, and
// nothing fails when the two drift: not the build, not go test, not tsc. That has
// cost three bugs so far. The JSON tags were renamed without the client following
// (`onlyif`, `repo`, `rev`, `fstype`), so a guarded command rendered as unguarded
// and a git resource rendered with no repository; `regexp`/`after`/`before` and
// `force_reset` were added and never mirrored, so the state tab could not show why
// one line_in_file rewrites and another appends; and splitting a converge summary
// into changed/managed rendered "NaN applied" on every row of the fleet list.
//
// So the mirror is checked. For each Go type below, every JSON tag must appear as
// a field on the named TypeScript interface. The check is deliberately one-way:
// the client may hold fields the API does not send yet (an optimistic addition is
// harmless), but a field the API *does* send and the client cannot name is a
// rendering bug waiting to happen.
func TestClientTypesMirrorTheAPI(t *testing.T) {

	source, err := os.ReadFile(filepath.Join("..", "..", "client", "src", "lib", "api", "types.ts"))
	if err != nil {
		t.Fatalf("reading the client's types: %v", err)
	}
	interfaces := parseInterfaces(string(source))

	// Go type -> the TypeScript interface that mirrors it.
	mirrors := []struct {
		value      any
		interface_ string
	}{
		{File{}, "FileResource"},
		{Package{}, "PackageResource"},
		{Service{}, "ServiceResource"},
		{Command{}, "CommandResource"},
		{UserAccount{}, "UserResource"},
		{Group{}, "GroupResource"},
		{Cron{}, "CronResource"},
		{Git{}, "GitResource"},
		{Archive{}, "ArchiveResource"},
		{Sysctl{}, "SysctlResource"},
		{Mount{}, "MountResource"},
		{KernelModule{}, "KernelModuleResource"},
		{LineInFile{}, "LineResource"},
		{BlockInFile{}, "BlockResource"},
		{Requirement{}, "Requirement"},
		{Selector{}, "Selector"},
		{Include{}, "Include"},
		{Profile{}, "Profile"},
		{Value{}, "Value"},
		{Module{}, "Module"},
		{ModuleParameter{}, "ModuleParameter"},
		{Step{}, "Step"},
		{Orchestration{}, "Orchestration"},
		{StepResult{}, "StepResult"},
		{OrchestrationRun{}, "OrchestrationRun"},
		{Schedule{}, "Schedule"},
		{ScheduleTarget{}, "ScheduleTarget"},
		{Reactor{}, "Reactor"},
		{Task{}, "Task"},
		{Agent{}, "Agent"},
		// The state response itself, and the one resource kind that only appears
		// inside it. Their absence from this list is why `DesiredState.Beacons`
		// could ride the wire for as long as it did with no client field to land
		// in: the mirror caught every resource the console renders and not the
		// envelope carrying them.
		{Beacon{}, "BeaconResource"},
		{Change{}, "ResourceChange"},
		{ResourceResult{}, "ResourceResult"},
		{StateReport{}, "StateReportData"},
		{DesiredState{}, "DesiredState"},
	}

	for _, mirror := range mirrors {
		name := reflect.TypeOf(mirror.value).Name()
		t.Run(name, func(t *testing.T) {
			fields, ok := interfaces[mirror.interface_]
			if !ok {
				t.Fatalf("client/src/lib/api/types.ts has no interface %q for types.%s", mirror.interface_, name)
			}
			for _, tag := range jsonTags(mirror.value) {
				if !fields[tag] {
					t.Errorf("types.%s sends %q, and %s does not have it: the console cannot render a field it cannot name",
						name, tag, mirror.interface_)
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

// parseInterfaces maps each `export interface` in the client's types to the field
// names it declares. Deliberately a small regexp rather than a TypeScript parser:
// the file is hand-written in one consistent style, and a check nobody can read is
// a check nobody maintains.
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
