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

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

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

// FunctionArgument describes one argument a fleet function reads.
//
// The list per function is closed, because resolveFunction's switch is closed:
// it reads the arguments named here and silently drops everything else. That
// silence is the whole reason this exists. A step written as
// `args = { name = "konfig-agent", version = "1.3.0" }` loses the pin, defaults
// `ensure` to present, finds the package already installed and reports the
// rollout a success - and a step written with `run` instead of `command`, which
// is how the `command` *resource* spells it, fails halfway through a
// maintenance window instead of in CI.
//
// Boolean marks an argument resolveFunction reads as a bool. It matters because
// a manifest's args are `map[string]string` - HCL cannot put a real bool there -
// so `required = "true"` has to be coerced, and a value that is neither true nor
// false has to be refused rather than read as false. On `reboot`, false means
// "reboot unconditionally", so a typo that falls back to the zero value takes
// down every host the selector matched.
type FunctionArgument struct {
	Name string
	// Required arguments have no default: resolveFunction errors without them.
	Required bool
	// Boolean arguments accept the strconv.ParseBool spellings.
	Boolean bool
	// Values, when set, is the closed set the argument accepts.
	Values []string
}

// FunctionArguments maps each fleet function to the arguments it reads. It is
// the single description both `konfig validate` and the controlplane's
// resolveFunction answer to; catalogue_test.go reads resolveFunction's source to
// fail when the two drift.
//
// "converge" takes none: the controlplane special-cases it before
// resolveFunction is reached, re-applying the agent's own computed desired
// state, so anything passed as an argument is read by nothing at all.
var FunctionArguments = map[string][]FunctionArgument{
	"ping":     {},
	"converge": {},
	"command":  {{Name: "command", Required: true}},
	"query": {
		{Name: "query", Required: true, Values: QueryKinds},
		{Name: "path"},
	},
	"package": {
		{Name: "name", Required: true},
		{Name: "ensure", Values: []string{"present", "absent"}},
	},
	"service": {
		{Name: "name", Required: true},
		{Name: "ensure", Values: []string{"running", "stopped"}},
	},
	"file":   {{Name: "path", Required: true}},
	"reboot": {{Name: "required", Boolean: true}},
}

// QueryKinds are the questions the `query` function can ask of a host; see
// internal/agent/query.go, which is the switch that answers them.
var QueryKinds = []string{"disk", "memory", "load", "uptime", "interfaces", "packages"}

// argumentHints name the mistake that is worth naming rather than merely
// listing the accepted arguments against.
//
// `run` is the one that has to be here: the `command` *resource* in a config
// document is `command "migrate" { run = "..." }`, so `run` is the spelling an
// author already knows, and konfig's own documentation carried
// `function = "command"` with `args = { run = "..." }` in two examples. One
// spelling of one concept would have been better; since there are two, the error
// has to say which one belongs here.
var argumentHints = map[string]map[string]string{
	"command": {"run": "the command function takes `command`; `run` is how the command resource spells it in a document"},
	"package": {"version": "the package function cannot pin a version; a pin only exists on the declarative package resource"},
}

// KnownFunction reports whether the name is a fleet execution function.
func KnownFunction(function string) bool {
	_, ok := FunctionArguments[function]
	return ok
}

// CheckFunctionArgs reports every problem in one call's arguments: an argument
// the function does not read, a required one that is missing, a closed-set value
// that is not in the set, and a boolean that is spelled as neither true nor
// false. The strings are fragments, so a caller prefixes them with whatever
// declared the call ("orchestration %q step %q: ...").
//
// Values arrive as `interface{}` because that is the shape a step, a schedule
// target and a reactor all store; a manifest only ever puts strings in there,
// and the API path can put a real bool. Anything else is reported rather than
// coerced.
//
// Unknown function is not reported here: the caller says that, with the list of
// functions, and reporting the arguments of a function that does not exist on
// top of it would be noise.
func CheckFunctionArgs(function string, args map[string]interface{}) []string {

	expected, known := FunctionArguments[function]
	if !known {
		return nil
	}

	problems := []string{}

	byName := map[string]FunctionArgument{}
	accepted := make([]string, 0, len(expected))
	for _, argument := range expected {
		byName[argument.Name] = argument
		accepted = append(accepted, argument.Name)
	}

	for _, name := range sortedArgNames(args) {
		argument, reads := byName[name]
		if !reads {
			problem := fmt.Sprintf("passes %q to function %q, which does not read it", name, function)
			if hint, ok := argumentHints[function][name]; ok {
				problem += " (" + hint + ")"
			} else if len(accepted) > 0 {
				problem += fmt.Sprintf(" (it reads: %s)", strings.Join(accepted, ", "))
			} else {
				problem += " (it reads no arguments)"
			}
			problems = append(problems, problem)
			continue
		}
		if problem := checkArgValue(function, argument, args[name]); problem != "" {
			problems = append(problems, problem)
		}
	}

	for _, argument := range expected {
		if !argument.Required {
			continue
		}
		value, supplied := args[argument.Name]
		if text, isText := value.(string); supplied && text == "" && isText {
			supplied = false
		}
		if !supplied {
			problems = append(problems, fmt.Sprintf("runs function %q without %q, which it requires and would fail on at dispatch", function, argument.Name))
		}
	}

	return problems
}

// checkArgValue reports one argument's value against what the function accepts,
// or "" when it is fine.
func checkArgValue(function string, argument FunctionArgument, value interface{}) string {

	text, isText := value.(string)
	if !isText {
		if _, isBool := value.(bool); isBool && argument.Boolean {
			return ""
		}
		return fmt.Sprintf("passes %q to function %q as %T; arguments are strings", argument.Name, function, value)
	}

	if argument.Boolean {
		if _, err := strconv.ParseBool(text); err != nil {
			return fmt.Sprintf("passes %s = %q to function %q, which reads it as a boolean (want \"true\" or \"false\")", argument.Name, text, function)
		}
		return ""
	}

	if len(argument.Values) > 0 && text != "" && !contains(argument.Values, text) {
		return fmt.Sprintf("passes %s = %q to function %q (want one of: %s)",
			argument.Name, text, function, strings.Join(argument.Values, ", "))
	}

	return ""
}

// sortedArgNames orders an args map's keys, so a repo's problems come out in the
// same order on every run.
func sortedArgNames(args map[string]interface{}) []string {
	names := make([]string, 0, len(args))
	for name := range args {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
