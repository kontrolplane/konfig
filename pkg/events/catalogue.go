// Package events holds the closed set of events konfig can emit, the beacon
// types that produce some of them, and the functions a reactor can run.
//
// It exists because a reactor pattern that matches nothing is silent: the
// manifest parser checked the action and the cron expression but never the
// event, so a `reactor` on an event no agent publishes validated clean, synced
// clean, and simply never fired. The example config repo carried exactly that
// for as long as it existed - two reactors on `beacon.disk_low`, where the
// beacon emits `disk_high` - so the repo's demonstration of the `run` and
// `webhook` actions was dead config nothing complained about.
//
// The list is closed: konfig emits from a fixed set of call sites in the
// controlplane and the agent. Keeping it here means `konfig validate` can refuse
// a pattern nothing can match before the config is merged, and
// catalogue_test.go reads the two commands' sources to fail when a new emit site
// appears that this file does not describe.
package events

// Categories maps each event category to the events it can carry.
var Categories = map[string][]string{
	// An agent's lifecycle, published by the controlplane as it tracks the fleet.
	"agent": {"registered", "online", "offline", "deregistered"},
	// Agent-side watchers. agent_booted fires once on start; the rest are
	// edge-triggered transitions of a `beacon` resource.
	"beacon": {"agent_booted", "file_changed", "service_up", "service_down", "disk_high"},
	// One agent's result within a fleet fan-out.
	"job": {"returned"},
	// A converge (state run) result.
	"state": {"result"},
	// A git-source sync. A successful no-op sync publishes nothing.
	"config":        {"synced", "sync_failed"},
	"orchestration": {"started", "step", "completed"},
	"schedule":      {"fired", "failed"},
	// Never emitted for a reactor-category trigger, which would loop.
	"reactor": {"fired"},
	// A host's installed-package inventory was collected. Worth an event because
	// it is what an exposure answer's coverage is built from: a reactor can chase
	// the hosts that have not reported one, and "the inventory is three weeks old"
	// is otherwise invisible until somebody reads the number.
	"inventory": {"collected"},
}

// BeaconTypes are the conditions a `beacon` resource can watch.
var BeaconTypes = []string{"file", "service", "disk"}

// Functions are the fleet execution functions, which is also the set a reactor's
// `run` action and an orchestration step can name. `query` is the only read-only
// one: it answers a question about a host rather than changing it.
var Functions = []string{"ping", "command", "package", "service", "file", "converge", "query", "reboot"}

// KnownCategory reports whether the category is one konfig emits.
func KnownCategory(category string) bool {
	_, ok := Categories[category]
	return ok
}

// KnownEvent reports whether category/event names something konfig can emit. An
// empty field is a wildcard, matching the way a reactor pattern does: an empty
// category matches every event, and an empty event matches every event in its
// category.
//
// No category: the event must exist somewhere.
func KnownEvent(category, event string) bool {

	if event == "" {
		return category == "" || KnownCategory(category)
	}

	if category == "" {
		for _, events := range Categories {
			if contains(events, event) {
				return true
			}
		}
		return false
	}

	return contains(Categories[category], event)
}

// CategoriesOf names the categories that carry an event, for an error message
// that can say where the reader probably meant to look.
func CategoriesOf(event string) []string {
	var found []string
	for category, events := range Categories {
		if contains(events, event) {
			found = append(found, category)
		}
	}
	return found
}

// EventsIn returns the events a category carries.
func EventsIn(category string) []string { return Categories[category] }

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
