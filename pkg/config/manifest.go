package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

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

type hclManifestParameter struct {
	Name    string `hcl:"name,label"`
	Default string `hcl:"default,optional"`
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
func ParseManifest(dir string) (manifest Manifest, found bool, err error) {

	path := filepath.Join(dir, ManifestFile)
	if _, statErr := os.Stat(path); statErr != nil {
		return Manifest{}, false, nil
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return Manifest{}, true, err
	}

	// An object can be named directly (orchestration.rolling-deploy) as well as
	// quoted; see references.go.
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
		manifest.Profiles = append(manifest.Profiles, types.Profile{
			Name:     p.Name,
			Selector: toSelector(p.Requirements),
			Document: document,
			Includes: toIncludes(p.Includes),
			Priority: p.Priority,
		})
	}

	for _, v := range root.Values {
		data := v.Data
		if data == nil {
			data = map[string]string{}
		}
		manifest.Values = append(manifest.Values, types.Value{
			Name:     v.Name,
			Selector: toSelector(v.Requirements),
			Data:     data,
			Priority: v.Priority,
		})
	}

	for _, m := range root.Modules {
		document, err := readDocument(dir, m.Document)
		if err != nil {
			return Manifest{}, true, err
		}
		manifest.Modules = append(manifest.Modules, types.Module{
			Name:       m.Name,
			Document:   document,
			Parameters: toParameters(m.Parameters),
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
			Name:     r.Name,
			Category: r.Category,
			Event:    r.Event,
			Action:   r.Action,
			Function: r.Function,
			// Reactor args round-trip through storage as {}, so absent stays
			// an empty map here (keeps reconcile no-op detection exact).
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
			steps = append(steps, types.Step{
				Name:              s.Name,
				Selector:          toSelector(s.Requirements),
				Function:          s.Function,
				Args:              toArgs(s.Args, false),
				Batch:             s.Batch,
				Require:           emptyToNil(s.Require),
				ContinueOnFailure: s.ContinueOnFailure,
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
			schedule.Target = types.ScheduleTarget{
				Selector: toSelector(s.Requirements),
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

// readDocument reads a document file referenced by the manifest, rejecting
// paths that escape the repo directory.
func readDocument(dir, rel string) (string, error) {

	clean := filepath.Join(dir, filepath.FromSlash(rel))
	if !within(dir, clean) {
		return "", fmt.Errorf("document %q escapes the repository", rel)
	}

	content, err := os.ReadFile(clean)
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

func toSelector(requirements []hclRequirement) types.Selector {
	out := types.Selector{Requirements: []types.Requirement{}}
	for _, r := range requirements {
		out.Requirements = append(out.Requirements, types.Requirement{
			Fact:     r.Fact,
			Operator: types.SelectorOperator(r.Operator),
			Value:    r.Value,
			Values:   r.Values,
		})
	}
	return out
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
