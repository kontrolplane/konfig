package config

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/cron"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclsimple"
)

// ManifestFile is the well-known manifest at the root of a config repo. It
// declares the org's profiles, values, and modules; the git source reconciles
// the org to match it.
const ManifestFile = "konfig.hcl"

// Manifest is a config repo's declared profiles, values, modules, reactors,
// orchestrations, and schedules, parsed from konfig.hcl. Ids and organisation
// are assigned by the controlplane at reconcile time, so they are absent here.
type Manifest struct {
	Profiles       []types.Profile
	Values         []types.Value
	Modules        []types.Module
	Reactors       []types.Reactor
	Orchestrations []types.Orchestration
	Schedules      []ManifestSchedule
	SSHHosts       []types.SSHHost
}

// ManifestSchedule pairs a schedule with the orchestration name it references
// (empty for run schedules); the name resolves to an id at reconcile time,
// after the manifest's orchestrations have been reconciled.
type ManifestSchedule struct {
	Schedule      types.Schedule
	Orchestration string
}

// hclManifest mirrors konfig.hcl. Selectors and includes are expressed as
// nested blocks that map one-to-one onto the existing types, so no new concept
// is introduced: a profile's document is a path (resolved against the repo),
// keeping resource HCL in its own highlighted, per-agent-rendered file.
type hclManifest struct {
	Profiles       []hclManifestProfile       `hcl:"profile,block"`
	Values         []hclManifestValue         `hcl:"value,block"`
	Modules        []hclManifestModule        `hcl:"module,block"`
	Reactors       []hclManifestReactor       `hcl:"reactor,block"`
	Orchestrations []hclManifestOrchestration `hcl:"orchestration,block"`
	Schedules      []hclManifestSchedule      `hcl:"schedule,block"`
	SSHHosts       []hclManifestSSHHost       `hcl:"ssh_host,block"`
}

type hclManifestSSHHost struct {
	Name    string            `hcl:"name,label"`
	Address string            `hcl:"address"`
	User    string            `hcl:"user,optional"`
	Port    int               `hcl:"port,optional"`
	Facts   map[string]string `hcl:"facts,optional"`
}

type hclManifestProfile struct {
	Name         string               `hcl:"name,label"`
	Document     string               `hcl:"document"`
	Priority     int                  `hcl:"priority,optional"`
	Requirements []hclRequirement     `hcl:"requirement,block"`
	Includes     []hclManifestInclude `hcl:"include,block"`
}

type hclManifestValue struct {
	Name         string            `hcl:"name,label"`
	Data         map[string]string `hcl:"data,optional"`
	Priority     int               `hcl:"priority,optional"`
	Requirements []hclRequirement  `hcl:"requirement,block"`
}

type hclManifestModule struct {
	Name       string                 `hcl:"name,label"`
	Document   string                 `hcl:"document"`
	Parameters []hclManifestParameter `hcl:"parameter,block"`
}

type hclRequirement struct {
	Fact     string   `hcl:"fact"`
	Operator string   `hcl:"operator"`
	Value    string   `hcl:"value,optional"`
	Values   []string `hcl:"values,optional"`
}

type hclManifestInclude struct {
	Module string            `hcl:"module,label"`
	Args   map[string]string `hcl:"args,optional"`
}

// Default is a pointer so an omitted attribute (nil, the parameter is required)
// reads differently from `default = ""` (declared, and empty); see
// types.ModuleParameter.
type hclManifestParameter struct {
	Name    string  `hcl:"name,label"`
	Default *string `hcl:"default,optional"`
}

type hclManifestReactor struct {
	Name       string            `hcl:"name,label"`
	Category   string            `hcl:"category,optional"`
	Event      string            `hcl:"event,optional"`
	Action     string            `hcl:"action"`
	Function   string            `hcl:"function,optional"`
	Args       map[string]string `hcl:"args,optional"`
	WebhookURL string            `hcl:"webhook_url,optional"`
}

type hclManifestOrchestration struct {
	Name  string    `hcl:"name,label"`
	Steps []hclStep `hcl:"step,block"`
}

type hclStep struct {
	Name              string            `hcl:"name,label"`
	Function          string            `hcl:"function"`
	Args              map[string]string `hcl:"args,optional"`
	Batch             string            `hcl:"batch,optional"`
	Require           []string          `hcl:"require,optional"`
	ContinueOnFailure bool              `hcl:"continue_on_failure,optional"`
	Requirements      []hclRequirement  `hcl:"requirement,block"`
	// The health gate. A block rather than two attributes so an absent gate is
	// absent rather than a pair of empty strings that has to be interpreted.
	Wait []hclWait `hcl:"wait,block"`
}

type hclWait struct {
	For     string `hcl:"for"`
	Timeout string `hcl:"timeout,optional"`
}

type hclManifestSchedule struct {
	Name          string            `hcl:"name,label"`
	Cron          string            `hcl:"cron"`
	Function      string            `hcl:"function,optional"`
	Args          map[string]string `hcl:"args,optional"`
	Batch         string            `hcl:"batch,optional"`
	Orchestration string            `hcl:"orchestration,optional"`
	Requirements  []hclRequirement  `hcl:"requirement,block"`
}

// ParseManifest reads dir/konfig.hcl and returns the declared config. found is
// false when no manifest is present, which callers treat as "files-only": the
// org's profiles/values/modules are left untouched rather than wiped. Each
// profile/module document is a path (relative to dir) whose file body becomes
// the document, stored verbatim and rendered per agent at converge time.
// The input is bounded first. The manifest comes from a repository anyone who
// can open a pull request contributes to, and HCL's parser recurses per nested
// block, so a deeply nested document overflows the stack - a fatal runtime
// error rather than a panic, which no recover can contain: the process dies
// and, because parsing happens in the sync loop, comes back up and dies again.
// Bounding the input is the only defence, and both bounds are far above any
// real manifest.
//
// An object can be named directly (orchestration.rolling-deploy) as well as
// quoted; see references.go. Reactor args round-trip through storage as {}, so
// absent stays an empty map here, which keeps reconcile's no-op detection
// exact.
func ParseManifest(dir string) (manifest Manifest, found bool, err error) {

	path := filepath.Join(dir, ManifestFile)
	if _, statErr := os.Stat(path); statErr != nil {
		return Manifest{}, false, nil
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return Manifest{}, true, err
	}

	if err := checkManifestBounds(data); err != nil {
		return Manifest{}, true, err
	}

	var root hclManifest
	context := &hcl.EvalContext{Variables: manifestReferences(data)}
	if err := hclsimple.Decode(ManifestFile, data, context, &root); err != nil {
		return Manifest{}, true, err
	}

	for _, p := range root.Profiles {
		document, err := readDocument(dir, p.Document)
		if err != nil {
			return Manifest{}, true, err
		}
		selector, err := toSelector(fmt.Sprintf("profile %q", p.Name), p.Requirements)
		if err != nil {
			return Manifest{}, true, err
		}

		manifest.Profiles = append(manifest.Profiles, types.Profile{
			Name:         p.Name,
			Selector:     selector,
			Document:     document,
			DocumentPath: p.Document,
			Includes:     toIncludes(p.Includes),
			Priority:     p.Priority,
		})
	}

	// Ordered the way the database returns them, because the merge is last-wins
	// in slice order and the two have to agree.
	//
	// A plan renders through the same code as a converge - which is what makes it
	// trustworthy - but it was handed profiles in konfig.hcl declaration order
	// while a dispatch reads them `ORDER BY priority ASC, name ASC`. Wherever two
	// matching profiles declare the same resource id and the declaration order
	// differs from priority order, the plan reported a change that would not
	// happen, or missed one that would. The code was shared; the input ordering
	// was not.
	sort.SliceStable(manifest.Profiles, func(i, j int) bool {
		if manifest.Profiles[i].Priority != manifest.Profiles[j].Priority {
			return manifest.Profiles[i].Priority < manifest.Profiles[j].Priority
		}
		return manifest.Profiles[i].Name < manifest.Profiles[j].Name
	})

	for _, v := range root.Values {
		data := v.Data
		if data == nil {
			data = map[string]string{}
		}
		selector, err := toSelector(fmt.Sprintf("value %q", v.Name), v.Requirements)
		if err != nil {
			return Manifest{}, true, err
		}

		manifest.Values = append(manifest.Values, types.Value{
			Name:     v.Name,
			Selector: selector,
			Data:     data,
			Priority: v.Priority,
		})
	}

	// Sorted once here rather than per agent. planVars copied and re-sorted the
	// whole slice inside its per-agent loop, which is a thousand allocations and
	// a thousand sorts of an identical slice on a thousand-host plan - and it is
	// also the evidence that the ordering mattered and had been noticed for
	// values while the profiles above went unsorted.
	sort.SliceStable(manifest.Values, func(i, j int) bool {
		if manifest.Values[i].Priority != manifest.Values[j].Priority {
			return manifest.Values[i].Priority < manifest.Values[j].Priority
		}
		return manifest.Values[i].Name < manifest.Values[j].Name
	})

	for _, m := range root.Modules {
		document, err := readDocument(dir, m.Document)
		if err != nil {
			return Manifest{}, true, err
		}
		manifest.Modules = append(manifest.Modules, types.Module{
			Name:         m.Name,
			Document:     document,
			DocumentPath: m.Document,
			Parameters:   toParameters(m.Parameters),
		})
	}

	for _, r := range root.Reactors {
		switch r.Action {
		case types.ReactorActionConverge, types.ReactorActionRun, types.ReactorActionWebhook:
		default:
			return Manifest{}, true, fmt.Errorf("reactor %q: action must be converge, run, or webhook", r.Name)
		}
		if r.Action == types.ReactorActionRun && r.Function == "" {
			return Manifest{}, true, fmt.Errorf("reactor %q: a run action needs a function", r.Name)
		}
		if r.Action == types.ReactorActionWebhook && r.WebhookURL == "" {
			return Manifest{}, true, fmt.Errorf("reactor %q: a webhook action needs webhook_url", r.Name)
		}
		manifest.Reactors = append(manifest.Reactors, types.Reactor{
			Name:       r.Name,
			Category:   r.Category,
			Event:      r.Event,
			Action:     r.Action,
			Function:   r.Function,
			Args:       toArgs(r.Args, true),
			WebhookURL: r.WebhookURL,
		})
	}

	orchestrations := map[string]bool{}
	for _, o := range root.Orchestrations {
		orchestrations[o.Name] = true

		stepNames := map[string]bool{}
		for _, s := range o.Steps {
			stepNames[s.Name] = true
		}

		steps := []types.Step{}
		for _, s := range o.Steps {
			for _, required := range s.Require {
				if !stepNames[required] {
					return Manifest{}, true, fmt.Errorf("orchestration %q: step %q requires unknown step %q", o.Name, s.Name, required)
				}
			}
			gate, err := toWait(o.Name, s)
			if err != nil {
				return Manifest{}, true, err
			}
			selector, err := toSelector(fmt.Sprintf("orchestration %q step %q", o.Name, s.Name), s.Requirements)
			if err != nil {
				return Manifest{}, true, err
			}

			steps = append(steps, types.Step{
				Name:              s.Name,
				Selector:          selector,
				Function:          s.Function,
				Args:              toArgs(s.Args, false),
				Batch:             s.Batch,
				Require:           emptyToNil(s.Require),
				ContinueOnFailure: s.ContinueOnFailure,
				Wait:              gate,
			})
		}
		manifest.Orchestrations = append(manifest.Orchestrations, types.Orchestration{Name: o.Name, Steps: steps})
	}

	for _, s := range root.Schedules {
		if (s.Function == "") == (s.Orchestration == "") {
			return Manifest{}, true, fmt.Errorf("schedule %q: set exactly one of function or orchestration", s.Name)
		}
		if _, err := cron.Parse(s.Cron); err != nil {
			return Manifest{}, true, fmt.Errorf("schedule %q: %v", s.Name, err)
		}

		schedule := types.Schedule{Name: s.Name, Cron: s.Cron}
		if s.Orchestration != "" {
			if !orchestrations[s.Orchestration] {
				return Manifest{}, true, fmt.Errorf("schedule %q references unknown orchestration %q", s.Name, s.Orchestration)
			}
			schedule.Kind = types.ScheduleKindOrchestration
		} else {
			schedule.Kind = types.ScheduleKindRun
			selector, err := toSelector(fmt.Sprintf("schedule %q", s.Name), s.Requirements)
			if err != nil {
				return Manifest{}, true, err
			}

			schedule.Target = types.ScheduleTarget{
				Selector: selector,
				Function: s.Function,
				Args:     toArgs(s.Args, false),
				Batch:    s.Batch,
			}
		}
		manifest.Schedules = append(manifest.Schedules, ManifestSchedule{Schedule: schedule, Orchestration: s.Orchestration})
	}

	for _, h := range root.SSHHosts {
		facts := h.Facts
		if facts == nil {
			facts = map[string]string{}
		}
		user := h.User
		if user == "" {
			user = "root"
		}
		port := h.Port
		if port == 0 {
			port = 22
		}
		manifest.SSHHosts = append(manifest.SSHHosts, types.SSHHost{
			Name:    h.Name,
			Address: h.Address,
			User:    user,
			Port:    port,
			Facts:   facts,
		})
	}

	if err := rejectDuplicates(manifest); err != nil {
		return Manifest{}, true, err
	}

	return manifest, true, nil
}

// rejectDuplicates fails the parse when two blocks of the same kind share a
// name: reconciliation is keyed by name, so a duplicate would silently
// double-create or overwrite.
func rejectDuplicates(manifest Manifest) error {

	check := func(kind string, names []string) error {
		seen := map[string]bool{}
		for _, name := range names {
			if seen[name] {
				return fmt.Errorf("duplicate %s %q", kind, name)
			}
			seen[name] = true
		}
		return nil
	}

	profiles := []string{}
	for _, p := range manifest.Profiles {
		profiles = append(profiles, p.Name)
	}
	values := []string{}
	for _, v := range manifest.Values {
		values = append(values, v.Name)
	}
	modules := []string{}
	for _, m := range manifest.Modules {
		modules = append(modules, m.Name)
	}
	reactors := []string{}
	for _, r := range manifest.Reactors {
		reactors = append(reactors, r.Name)
	}
	orchestrations := []string{}
	for _, o := range manifest.Orchestrations {
		orchestrations = append(orchestrations, o.Name)
	}
	schedules := []string{}
	for _, s := range manifest.Schedules {
		schedules = append(schedules, s.Schedule.Name)
	}
	sshHosts := []string{}
	for _, h := range manifest.SSHHosts {
		sshHosts = append(sshHosts, h.Name)
	}

	for kind, names := range map[string][]string{
		"profile": profiles, "value": values, "module": modules,
		"reactor": reactors, "orchestration": orchestrations, "schedule": schedules,
		"ssh_host": sshHosts,
	} {
		if err := check(kind, names); err != nil {
			return err
		}
	}
	return nil
}

const (
	// maxManifestBytes bounds konfig.hcl. Generous by two orders of magnitude: a
	// manifest is a list of declarations, and the example repo's is a few
	// kilobytes. Documents are read separately and are not covered by this.
	maxManifestBytes = 1 << 20
	// maxManifestDepth bounds block nesting. The deepest real nesting is
	// orchestration > step > requirement, so three; this leaves ample room while
	// keeping the parser far away from the recursion depth that kills the process.
	maxManifestDepth = 64
)

// checkManifestBounds rejects a manifest large or deeply nested enough to be a
// denial of service rather than configuration.
func checkManifestBounds(data []byte) error {

	if len(data) > maxManifestBytes {
		return fmt.Errorf("%s is %d bytes, over the %d-byte limit", ManifestFile, len(data), maxManifestBytes)
	}

	if depth := maxBlockDepth(data); depth > maxManifestDepth {
		return fmt.Errorf("%s nests blocks %d deep, over the limit of %d", ManifestFile, depth, maxManifestDepth)
	}

	return nil
}

// maxBlockDepth reports the deepest brace nesting in src, skipping comments and
// quoted strings so that an interpolation ("${value.env}") or a brace inside a
// string does not read as structure.
//
// This is a bound check, not a parser: it only has to separate a real manifest
// (single digits) from one built to exhaust the stack (thousands). Heredoc bodies
// are not skipped, so unbalanced braces inside one count toward the depth; with a
// limit of 64 that cannot plausibly reject real configuration.
func maxBlockDepth(src []byte) int {

	depth, deepest := 0, 0

	for i := 0; i < len(src); i++ {
		switch {
		case src[i] == '#', src[i] == '/' && i+1 < len(src) && src[i+1] == '/':
			for i < len(src) && src[i] != '\n' {
				i++
			}

		case src[i] == '/' && i+1 < len(src) && src[i+1] == '*':
			i += 2
			for i+1 < len(src) && !(src[i] == '*' && src[i+1] == '/') {
				i++
			}
			i++

		case src[i] == '"':
			i++
			for i < len(src) && src[i] != '"' {
				if src[i] == '\\' {
					i++
				}
				i++
			}

		case src[i] == '{':
			depth++
			if depth > deepest {
				deepest = depth
			}

		case src[i] == '}':
			if depth > 0 {
				depth--
			}
		}
	}

	return deepest
}

// readDocument reads a document file referenced by the manifest, rejecting
// paths that escape the repo directory.
//
// The lexical check is not enough on its own: `document = "files/link"` where
// link is a committed symlink to /etc/shadow cleans to a path inside the repo,
// and reading it would follow the link and turn any file the controlplane can
// read into a profile document rendered onto matching agents. So the entry has to
// be a regular file, and the path is re-checked after symlinks are resolved.
//
// Lstat, not Stat: the point is to see the link itself rather than its
// target. A parent directory can be the link instead of the file, so
// resolve the whole path and check containment again. EvalSymlinks also
// resolves the repo dir itself, which matters when the checkout lives under
// a symlinked temp dir (/var -> /private/var on macOS), where comparing an
// unresolved dir against a resolved path would reject a legitimate
// document.
func readDocument(dir, rel string) (string, error) {

	clean := filepath.Join(dir, filepath.FromSlash(rel))
	if !within(dir, clean) {
		return "", fmt.Errorf("document %q escapes the repository", rel)
	}

	info, err := os.Lstat(clean)
	if err != nil {
		return "", fmt.Errorf("reading document %q: %w", rel, err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("document %q is not a regular file (%s)", rel, info.Mode().Type())
	}

	resolved, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", fmt.Errorf("reading document %q: %w", rel, err)
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", fmt.Errorf("reading document %q: %w", rel, err)
	}
	if !within(resolvedDir, resolved) {
		return "", fmt.Errorf("document %q escapes the repository", rel)
	}

	content, err := os.ReadFile(resolved)
	if err != nil {
		return "", fmt.Errorf("reading document %q: %w", rel, err)
	}
	return string(content), nil
}

// within reports whether path is inside dir (guards against ../ traversal).
func within(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// toSelector converts a manifest's requirements, refusing one the matcher could
// never evaluate.
//
// The operator used to be cast straight to types.SelectorOperator with nothing
// checking it, and the matcher answers false for an operator it does not
// recognise - correctly, since a selector that cannot be evaluated must not
// match. Together those two reasonable decisions meant `operator = "eq"`
// parsed, passed konfig validate, passed konfig plan with "0 of N agents would
// change", synced, and then matched zero hosts forever, with nothing anywhere
// reporting it. A config repository can be green on every gate the project
// ships and still target nothing.
//
// Rejecting it here rather than in validate is deliberate: ParseManifest is
// what the controlplane's git sync runs, so a failure here stops the selector
// reaching the database rather than only failing somebody's pull request. It is
// also the established shape in this file, which already fails hard on a bad
// reactor action, a bad cron expression and a dangling reference.
//
// subject names what is being parsed - `profile "web"` - because a manifest can
// hold dozens of selectors and the operator string alone does not say which one.
func toSelector(subject string, requirements []hclRequirement) (types.Selector, error) {

	out := types.Selector{Requirements: []types.Requirement{}}

	for _, r := range requirements {

		operator := types.SelectorOperator(r.Operator)

		if !operator.Known() {
			message := fmt.Sprintf("%s: requirement on fact %q has unknown operator %q, which matches no agent at all (operators: %s)",
				subject, r.Fact, r.Operator, types.OperatorList())
			if suggestion := nearestOperator(r.Operator); suggestion != "" {
				message += fmt.Sprintf("; did you mean %q?", suggestion)
			}
			return types.Selector{}, errors.New(message)
		}

		// A list where the operator reads a single value, or the reverse. Both
		// used to be accepted and then ignored by the matcher: `equals` with a
		// values list degenerated to comparing against the empty string, which
		// matches only hosts whose fact is empty - a selector that looks like it
		// names three roles and in fact names none of them.
		switch operator {
		case types.OperatorIn:
			// The wrong-field complaint first: `in` with a value and no values
			// is true of both checks, and naming the confusion is more use than
			// naming its consequence.
			if r.Value != "" {
				return types.Selector{}, fmt.Errorf("%s: requirement on fact %q uses operator \"in\", which reads values and ignores value",
					subject, r.Fact)
			}
			if len(r.Values) == 0 {
				return types.Selector{}, fmt.Errorf("%s: requirement on fact %q uses operator \"in\", which needs a non-empty values list",
					subject, r.Fact)
			}
		case types.OperatorExists:
			if r.Value != "" || len(r.Values) > 0 {
				return types.Selector{}, fmt.Errorf("%s: requirement on fact %q uses operator \"exists\", which tests only that the fact is reported and ignores value and values",
					subject, r.Fact)
			}
		default:
			if len(r.Values) > 0 {
				return types.Selector{}, fmt.Errorf("%s: requirement on fact %q uses operator %q, which reads value and ignores values",
					subject, r.Fact, r.Operator)
			}
		}

		// A pattern that cannot compile is a selector that can never match, and
		// path.Match's error is discarded at match time for the same
		// fail-closed reason the unknown operator was. Catching it costs one
		// call, here, where there is somebody to tell.
		if operator == types.OperatorMatches {
			if _, err := path.Match(r.Value, ""); err != nil {
				return types.Selector{}, fmt.Errorf("%s: requirement on fact %q has a malformed glob %q, which matches no agent at all: %w",
					subject, r.Fact, r.Value, err)
			}
		}

		out.Requirements = append(out.Requirements, types.Requirement{
			Fact:     r.Fact,
			Operator: operator,
			Value:    r.Value,
			Values:   r.Values,
		})
	}

	return out, nil
}

// nearestOperator suggests a real operator for a near miss, so the common
// mistakes - a symbol, a dash for an underscore, the wrong case, the
// abbreviation every other tool uses - name their own fix.
func nearestOperator(written string) string {

	normalised := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(written), "-", "_"))

	for _, operator := range types.Operators {
		if normalised == string(operator) {
			return string(operator)
		}
	}

	switch normalised {
	case "eq", "==", "=", "is", "equal":
		return string(types.OperatorEquals)
	case "ne", "!=", "<>", "not", "notequals", "isnt":
		return string(types.OperatorNotEquals)
	case "match", "glob", "like", "regex", "regexp", "pattern":
		return string(types.OperatorMatches)
	case "oneof", "one_of", "any", "contains", "includes":
		return string(types.OperatorIn)
	case "exist", "present", "has", "defined":
		return string(types.OperatorExists)
	}

	return ""
}

func toIncludes(includes []hclManifestInclude) []types.Include {
	out := []types.Include{}
	for _, i := range includes {
		args := i.Args
		if args == nil {
			args = map[string]string{}
		}
		out = append(out, types.Include{Module: i.Module, Args: args})
	}
	return out
}

func toParameters(parameters []hclManifestParameter) []types.ModuleParameter {
	out := []types.ModuleParameter{}
	for _, p := range parameters {
		out = append(out, types.ModuleParameter{Name: p.Name, Default: p.Default})
	}
	return out
}

// toArgs converts manifest args into the runtime shape. keepEmpty makes an
// absent map an empty one (reactor args round-trip through storage as {});
// schedule and step args round-trip as omitted, so absent stays nil there.
// The distinction keeps reconcile's no-op detection exact.
func toArgs(args map[string]string, keepEmpty bool) map[string]interface{} {
	if len(args) == 0 {
		if keepEmpty {
			return map[string]interface{}{}
		}
		return nil
	}
	out := make(map[string]interface{}, len(args))
	for key, value := range args {
		out[key] = value
	}
	return out
}

// emptyToNil normalises an empty slice to nil, matching how omitempty fields
// round-trip through storage.
func emptyToNil(list []string) []string {
	if len(list) == 0 {
		return nil
	}
	return list
}

// toWait converts a step's health gate, refusing anything the engine could not
// honour.
//
// Validated here rather than at run time on purpose: a gate spelled wrong is the
// worst possible thing to discover during a patch window, and a run that
// silently ignored an unrecognised `for` would take the next wave of a service
// down while the manifest claims it waits. The same argument the reactor event
// catalogue makes about a pattern nothing can match.
func toWait(orchestration string, step hclStep) (*types.Wait, error) {

	if len(step.Wait) == 0 {
		return nil, nil
	}
	if len(step.Wait) > 1 {
		return nil, fmt.Errorf("orchestration %q: step %q declares %d wait blocks; a step has one health gate",
			orchestration, step.Name, len(step.Wait))
	}

	gate := step.Wait[0]

	switch gate.For {
	case types.WaitForOnline, types.WaitForConverged:
	default:
		return nil, fmt.Errorf("orchestration %q: step %q waits for %q (want %s or %s)",
			orchestration, step.Name, gate.For, types.WaitForOnline, types.WaitForConverged)
	}

	if gate.Timeout != "" {
		duration, err := time.ParseDuration(gate.Timeout)
		if err != nil {
			return nil, fmt.Errorf("orchestration %q: step %q has an unreadable wait timeout %q: %w",
				orchestration, step.Name, gate.Timeout, err)
		}
		if duration <= 0 {
			return nil, fmt.Errorf("orchestration %q: step %q has a wait timeout of %s, which would fail the gate immediately",
				orchestration, step.Name, gate.Timeout)
		}
	}

	return &types.Wait{For: gate.For, Timeout: gate.Timeout}, nil
}
