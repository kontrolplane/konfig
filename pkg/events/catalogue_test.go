package events

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// The catalogue is only worth anything if it stays true: konfig validate refuses
// a reactor pattern that is not in it, so an emit site this file does not
// describe turns a working reactor into a rejected one.
//
// Rather than trusting a comment, read the call sites. Every emitEvent in the
// controlplane and every beacon emit in the agent is a string literal pair, so
// the ones written literally can be checked directly; the handful built from a
// helper (a sync outcome, a beacon's transition) are named below with the
// function that produces them, so adding one there fails here too.
//
// The pattern matches both spellings deliberately: the controlplane's own
// emitEvent, and the EmitEvent a subsystem package calls back through. A
// subsystem that emits does so through the interface, so matching only the
// lowercase form would stop reading exactly the call sites that moved out.
var emitCall = regexp.MustCompile(`[eE]mitEvent\(\s*"([a-z_]+)",\s*"([a-z_]+)"`)

// TestCatalogueCoversEveryLiteralEmitSite walks every directory that can emit.
// A new subsystem package carved out of the controlplane has to be added to
// that list or its events stop being checked - which is the failure this test
// exists to prevent, so it is worth the line.
func TestCatalogueCoversEveryLiteralEmitSite(t *testing.T) {

	for _, dir := range []string{
		"../../internal/controlplane",
		"../../internal/controlplane/gitsync",
		"../../internal/agent",
	} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}

		for _, entry := range entries {
			if !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
				continue
			}
			source, err := os.ReadFile(filepath.Join(dir, entry.Name()))
			if err != nil {
				t.Fatal(err)
			}

			for _, match := range emitCall.FindAllStringSubmatch(string(source), -1) {
				category, event := match[1], match[2]
				if !KnownCategory(category) {
					t.Errorf("%s/%s emits category %q, which the catalogue does not list",
						entry.Name(), dir, category)
					continue
				}
				if !contains(Categories[category], event) {
					t.Errorf("%s emits %s.%s, which the catalogue does not list (has %v)",
						entry.Name(), category, event, Categories[category])
				}
			}
		}
	}
}

// The events built by a helper rather than written at the call site: a git sync
// names its event from its outcome, and a beacon from its transition. They are
// checked by reading the functions that return them.
// The pattern is a quoted lower_snake literal returned by the file, over-broad
// on purpose: a name it misses is a name the catalogue is not checked against,
// and the cost of a false positive is one line in the allow-list - which holds
// the strings these files return that are not event names, such as
// fileSignature's "no such file" signature.
func TestCatalogueCoversTheDerivedEventNames(t *testing.T) {

	cases := []struct {
		file     string
		category string
	}{
		{"../../internal/controlplane/gitsync/gitsync.go", "config"},
		{"../../internal/agent/beacon.go", "beacon"},
	}

	returned := regexp.MustCompile(`return "([a-z][a-z_]+)"`)

	notEvents := map[string]bool{
		"absent": true,
	}

	for _, tc := range cases {
		source, err := os.ReadFile(tc.file)
		if err != nil {
			t.Fatal(err)
		}
		for _, match := range returned.FindAllStringSubmatch(string(source), -1) {
			name := match[1]
			if notEvents[name] {
				continue
			}
			if !contains(Categories[tc.category], name) {
				t.Errorf("%s returns %q, which is not in the %s catalogue (has %v)",
					filepath.Base(tc.file), name, tc.category, Categories[tc.category])
			}
		}
	}
}

// TestKnownEventWildcards covers the empty-field forms a reactor may declare.
//
// An empty event matches its whole category; an empty category with a named
// event is legal and matches that event wherever it comes from; and both empty
// matches everything, which is a reactor on the whole bus. It also pins the
// example config repo's long-standing typo: the beacon emits disk_high, so a
// reactor on disk_low never fired.
func TestKnownEventWildcards(t *testing.T) {

	cases := []struct {
		category, event string
		want            bool
	}{
		{"beacon", "service_down", true},
		{"beacon", "disk_high", true},
		{"beacon", "disk_low", false},
		{"agent", "registered", true},
		{"agent", "service_down", false},
		{"typo", "registered", false},
		{"beacon", "", true},
		{"typo", "", false},
		{"", "service_down", true},
		{"", "not_an_event", false},
		{"", "", true},
	}

	for _, tc := range cases {
		if got := KnownEvent(tc.category, tc.event); got != tc.want {
			t.Errorf("KnownEvent(%q, %q) = %v, want %v", tc.category, tc.event, got, tc.want)
		}
	}
}

func TestCategoriesOfNamesWhereAnEventLives(t *testing.T) {
	if got := CategoriesOf("service_down"); len(got) != 1 || got[0] != "beacon" {
		t.Errorf("CategoriesOf(service_down) = %v, want [beacon]", got)
	}
	if got := CategoriesOf("nonsense"); len(got) != 0 {
		t.Errorf("CategoriesOf(nonsense) = %v, want none", got)
	}
}

// The console must be able to say the same thing `konfig validate` says: that a
// reactor's pattern names an event konfig can never publish. That needs the
// catalogue on both sides, and two copies of a closed set drift the moment one is
// edited - which is exactly how the example repo ended up with two reactors on
// `beacon.disk_low` that validated clean and never fired.
//
// So the console reads a fixture generated from this package, and this test is
// what makes the fixture binding: adding an event here without regenerating it
// fails, in the same shape as the selector-parity fixture pkg/targeting shares.
func TestConsoleCatalogueMatches(t *testing.T) {

	path := filepath.Join("..", "..", "client", "src", "lib", "event-catalogue.json")
	blob, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading the console's catalogue: %v", err)
	}

	var fixture struct {
		Categories  map[string][]string `json:"categories"`
		BeaconTypes []string            `json:"beacon_types"`
		Functions   []string            `json:"functions"`
	}
	if err := json.Unmarshal(blob, &fixture); err != nil {
		t.Fatalf("decoding the console's catalogue: %v", err)
	}

	regenerate := "regenerate it so the console can refuse the same patterns konfig validate does"

	if !reflect.DeepEqual(fixture.Categories, Categories) {
		t.Errorf("%s is out of date with events.Categories: %s\n  go:      %v\n  console: %v",
			path, regenerate, Categories, fixture.Categories)
	}
	if !reflect.DeepEqual(fixture.BeaconTypes, BeaconTypes) {
		t.Errorf("%s is out of date with events.BeaconTypes: %s", path, regenerate)
	}
	if !reflect.DeepEqual(fixture.Functions, Functions) {
		t.Errorf("%s is out of date with events.Functions: %s", path, regenerate)
	}
}

// An event name that lives in more than one category has to name all of them.
// `fired` is both a schedule firing and a reactor firing, and the error message
// that suggests where the reader meant to look is only useful if it does not
// stop at the first hit - "did you mean schedule.fired" on somebody who wrote
// `reactor.fierd` sends them to the wrong document.
//
// The order is not asserted: CategoriesOf walks a map, so it is whatever Go's
// iteration gives that run. That is fine for an error message and would not be
// for anything else, which is why this checks membership rather than a slice.
func TestCategoriesOfAnEventInSeveralCategories(t *testing.T) {

	shared := map[string]map[string]bool{}
	for category, events := range Categories {
		for _, event := range events {
			if shared[event] == nil {
				shared[event] = map[string]bool{}
			}
			shared[event][category] = true
		}
	}

	for event, categories := range shared {
		if len(categories) < 2 {
			continue
		}

		t.Run(event, func(t *testing.T) {
			found := map[string]bool{}
			for _, category := range CategoriesOf(event) {
				found[category] = true
			}
			for category := range categories {
				if !found[category] {
					t.Errorf("%q is carried by %q and CategoriesOf did not name it: an operator "+
						"who misspelt the event is pointed at the wrong category", event, category)
				}
			}
			if len(found) != len(categories) {
				t.Errorf("CategoriesOf(%q) = %v, want exactly %v", event, found, categories)
			}
		})
	}
}

// The catalogue is a closed set, so the lookups have to agree with each other
// for every entry in it rather than for the handful a hand-written case names.
// A category listed with no events, or an event that KnownEvent refuses in its
// own category, would each make `konfig validate` reject a pattern the bus
// really does publish - which is the failure that is hardest to argue with,
// because the operator is right and the tool is wrong.
func TestTheCatalogueAgreesWithItself(t *testing.T) {

	for category, events := range Categories {
		t.Run(category, func(t *testing.T) {

			if !KnownCategory(category) {
				t.Fatalf("%q is in Categories and KnownCategory refuses it", category)
			}
			if len(events) == 0 {
				t.Error("carries no events, so a reactor on the bare category matches nothing " +
					"and one on any event in it is refused")
			}
			if !reflect.DeepEqual(EventsIn(category), events) {
				t.Errorf("EventsIn = %v, want %v", EventsIn(category), events)
			}

			// the bare category is a wildcard over its own events.
			if !KnownEvent(category, "") {
				t.Error("a reactor on the bare category is refused")
			}

			seen := map[string]bool{}
			for _, event := range events {
				if seen[event] {
					t.Errorf("%q is listed twice", event)
				}
				seen[event] = true

				if !KnownEvent(category, event) {
					t.Errorf("%q is listed in this category and KnownEvent refuses the pair", event)
				}
				// and with no category, since an operator may write the event alone.
				if !KnownEvent("", event) {
					t.Errorf("%q is in the catalogue and KnownEvent refuses it without a category", event)
				}
			}
		})
	}

	// an unknown category is refused whether or not it is paired with an event
	// that exists elsewhere: `typo.registered` must not be accepted because
	// `agent.registered` is real.
	if KnownCategory("typo") || KnownEvent("typo", "") || KnownEvent("typo", "registered") {
		t.Error("an unknown category was accepted")
	}

	// and an unknown event inside a real category, which is the disk_low case.
	if KnownEvent("beacon", "disk_low") {
		t.Error("an event the beacon does not emit was accepted in its category")
	}
}

// A function name is what a reactor's `run` action and an orchestration step
// both dispatch on, so the list is a closed set the same way the events are. The
// read-only one is called out in the package comment as the thing that makes
// `query` different from the rest, and losing it from the list would silently
// make a read-only step undispatchable.
func TestFunctionsAndBeaconTypesAreDistinct(t *testing.T) {

	for name, values := range map[string][]string{"Functions": Functions, "BeaconTypes": BeaconTypes} {
		seen := map[string]bool{}
		for _, value := range values {
			if value == "" {
				t.Errorf("%s carries an empty name", name)
			}
			if seen[value] {
				t.Errorf("%s lists %q twice", name, value)
			}
			seen[value] = true
		}
	}

	if !contains(Functions, "query") {
		t.Error("the read-only `query` function is not in the list, so a step or a reactor " +
			"naming it cannot be dispatched")
	}
	for _, beacon := range BeaconTypes {
		if !contains([]string{"file", "service", "disk"}, beacon) {
			t.Errorf("beacon type %q has no events in the beacon category; a `beacon` resource "+
				"of this type watches something nothing can react to", beacon)
		}
	}
}
