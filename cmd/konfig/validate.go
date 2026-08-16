package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/events"
	"github.com/kontrolplane/konfig/pkg/types"
)

// sortedKeys orders a map's keys so a run's problems come out in the same order
// every time: CI output that reshuffles between runs reads as a change.
func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// sortedCategories names the event categories in a stable order, for an error
// message that lists what a reactor could have matched.
func sortedCategories() []string {
	names := make([]string, 0, len(events.Categories))
	for category := range events.Categories {
		names = append(names, category)
	}
	sort.Strings(names)
	return names
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

// cmdValidate validates a config repo locally: the manifest (which itself
// rejects duplicate names, bad reactor actions, bad cron expressions, and
// dangling schedule/step references), every document (parsed with placeholder
// variables), include references, and konfig:// sources against files/. No
// controlplane is needed, so it runs in CI on config-repo pull requests.
func cmdValidate(args []string) error {

	fs := flag.NewFlagSet("validate", flag.ExitOnError)
	dir := fs.String("d", ".", "config repository directory")
	describe(fs, synopsis{
		use:     "validate [-d <dir>]",
		summary: "check a config repo locally: no controlplane, no network.",
		examples: []string{
			"konfig validate                 # the repo in the current directory",
			"konfig validate -d ./config     # in CI, on a config-repo pull request",
		},
		notes: []string{`checks the manifest and every document it references, include arguments
against the module's parameters, konfig:// sources against files/, cron
expressions, duplicate names, and reactor patterns against the events konfig
can actually emit. exits 1 naming each problem, 0 when the repo is sound.`},
	})
	fs.Parse(args)

	summary, problems, warnings, err := validateRepoWithWarnings(*dir)
	if err != nil {
		return err
	}

	for _, problem := range problems {
		fmt.Fprintln(os.Stderr, "problem:", problem)
	}
	// Advisory, and printed even when the run passes: a warning nobody sees is
	// not a warning.
	for _, warning := range warnings {
		fmt.Fprintln(os.Stderr, "warning:", warning)
	}
	if len(problems) > 0 {
		return failedErrorf("%d problem(s) in %s", len(problems), *dir)
	}

	fmt.Println(summary)
	return nil
}

// konfigOwnedNames are the resource kinds whose label konfig chooses. The rest
// carry a name the host owns - a package, service, user, group, kernel module,
// sysctl key or mount point is spelled the way the OS spells it - so a dash in
// one of those is correct and must never be reported.
//
// The convention is underscores for konfig-owned names. `konfig fmt` cannot
// enforce it (hclwrite re-spaces tokens; it does not rename labels), so it lives
// here as a **warning**: a repo migrated from salt is full of dashes on day one,
// and a hard failure would make validate unadoptable exactly when it is most
// useful.
// `pkgrepo` and `systemd_unit` are deliberately absent for the same reason
// `package` is: neither label is konfig's to choose. A pkgrepo's name becomes the
// `[docker-ce]` section id dnf refers to and the filename apt reads, and a
// systemd_unit's name is what systemctl is called with - so `systemd_unit
// "my-app.service"` is spelled the way the host spells it, and "fixing" the dash
// would rename a unit out from under the thing that starts it.
var konfigOwnedNames = []string{"file", "command", "cron", "git", "archive", "line_in_file", "block_in_file", "beacon"}

// konfigOwnedLabels returns the "<kind>.<name>" ids of the resources whose label
// konfig chooses, reading the Id() every resource already carries rather than
// re-deriving names per kind.
func konfigOwnedLabels(state types.DesiredState) []string {

	ids := []string{}
	add := func(id string) {
		for _, kind := range konfigOwnedNames {
			if strings.HasPrefix(id, kind+".") {
				ids = append(ids, id)
				return
			}
		}
	}

	for _, r := range state.Files {
		add(r.Id())
	}
	for _, r := range state.Commands {
		add(r.Id())
	}
	for _, r := range state.Crons {
		add(r.Id())
	}
	for _, r := range state.Gits {
		add(r.Id())
	}
	for _, r := range state.Archives {
		add(r.Id())
	}
	for _, r := range state.Lines {
		add(r.Id())
	}
	for _, r := range state.Blocks {
		add(r.Id())
	}
	for _, r := range state.Beacons {
		add("beacon." + r.Name)
	}
	return ids
}

// validateRepo checks one config repo and returns a summary, the problems found,
// and warnings that do not fail the run. A manifest that fails to parse is
// returned as the error (the same condition that would fail a controlplane sync).
func validateRepo(dir string) (string, []string, error) {
	summary, problems, _, err := validateRepoWithWarnings(dir)
	return summary, problems, err
}

// validateRepoWithWarnings is validateRepo plus the advisory findings, which are
// reported but never fail the run.
func validateRepoWithWarnings(dir string) (string, []string, []string, error) {

	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return "", nil, nil, err
	}
	if !found {
		return "", nil, nil, fmt.Errorf("no %s found in %s", config.ManifestFile, dir)
	}

	problems := []string{}
	warnings := []string{}

	modules := map[string]types.Module{}
	for _, module := range manifest.Modules {
		modules[module.Name] = module
	}

	// checkInclude reads one include against the module it names. Neither mistake
	// it looks for fails a converge: the controlplane seeds params with every
	// declared parameter's default, so a missing argument renders as an empty
	// string and an argument that is not a parameter is dropped. Both are typos
	// that produce a quietly wrong file on a host, which is what makes them worth
	// catching here, in the check a config repo runs before the merge.
	checkInclude := func(profile string, include types.Include) {

		module, known := modules[include.Module]
		if !known {
			problems = append(problems, fmt.Sprintf("profile %q includes unknown module %q", profile, include.Module))
			return
		}

		declared := map[string]bool{}
		for _, parameter := range module.Parameters {
			declared[parameter.Name] = true
		}

		for _, arg := range sortedKeys(include.Args) {
			if !declared[arg] {
				problems = append(problems, fmt.Sprintf("profile %q passes %q to module %q, which has no such parameter", profile, arg, module.Name))
			}
		}

		for _, parameter := range module.Parameters {
			if _, supplied := include.Args[parameter.Name]; !supplied && parameter.Required() {
				problems = append(problems, fmt.Sprintf("profile %q includes module %q without %q, which has no default and would render empty", profile, module.Name, parameter.Name))
			}
		}
	}

	// checkDocument parses a document with placeholder variables and verifies
	// its konfig:// sources exist under files/. Sources whose name interpolates
	// a variable cannot be checked statically and are skipped.
	checkDocument := func(kind, name, document string) {
		state, err := config.Parse([]byte(document), config.CollectVariables([]byte(document)))
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s %q: %v", kind, name, err))
			return
		}
		for _, file := range state.Files {
			source := strings.TrimPrefix(file.Source, "konfig://")
			if source == file.Source || source == "" || strings.Contains(source, "//") {
				continue
			}
			if _, err := os.Stat(filepath.Join(dir, "files", filepath.FromSlash(source))); err != nil {
				problems = append(problems, fmt.Sprintf("%s %q: file %q references konfig://%s but files/%s is missing", kind, name, file.Name, source, source))
			}
		}
		// The naming convention: underscores for the names konfig owns. A warning,
		// never an error - a repo migrated from salt is full of dashes on day one,
		// and failing there would make validate unadoptable exactly when it is
		// most useful. Kinds whose label the host owns (package, service, user,
		// group, kernel_module, sysctl, mount) are deliberately not checked: a
		// dash in those is the OS's spelling, not a style choice.
		for _, id := range konfigOwnedLabels(state) {
			if strings.Contains(id, "-") {
				warnings = append(warnings, fmt.Sprintf("%s %q: %s uses dashes; konfig-owned names conventionally use underscores", kind, name, id))
			}
		}

		// Beacon types need no check here: config.Parse already rejects one the
		// agent does not watch, so an invalid type is reported above as a parse
		// failure before this sees the state. events.BeaconTypes exists for the
		// console and the catalogue, not for a second check.
	}

	// checkReactor refuses a pattern konfig can never publish. Nothing fails at
	// sync or at runtime for one of these: the reactor is stored, matched against
	// every event, and silently never fires, which is why the example config repo
	// carried two reactors on `beacon.disk_low` (the beacon emits `disk_high`) for
	// as long as it existed.
	checkReactor := func(reactor types.Reactor) {

		switch {
		case reactor.Category != "" && !events.KnownCategory(reactor.Category):
			problems = append(problems, fmt.Sprintf("reactor %q matches category %q, which konfig never emits (categories: %s)",
				reactor.Name, reactor.Category, strings.Join(sortedCategories(), ", ")))

		case !events.KnownEvent(reactor.Category, reactor.Event):
			problem := fmt.Sprintf("reactor %q matches %s.%s, which konfig never emits",
				reactor.Name, reactor.Category, reactor.Event)
			// Name where the event does live, since the usual cause is the right
			// event under the wrong category rather than an invented name.
			if elsewhere := events.CategoriesOf(reactor.Event); len(elsewhere) > 0 {
				problem += fmt.Sprintf(" (%s is emitted by %s)", reactor.Event, strings.Join(elsewhere, ", "))
			} else if reactor.Category != "" {
				problem += fmt.Sprintf(" (%s emits: %s)", reactor.Category, strings.Join(events.EventsIn(reactor.Category), ", "))
			}
			problems = append(problems, problem)
		}

		// A `run` action names a fleet function; anything else cannot be
		// dispatched, and the reactor fails only once it fires.
		if reactor.Action == types.ReactorActionRun && !contains(events.Functions, reactor.Function) {
			problems = append(problems, fmt.Sprintf("reactor %q runs function %q, which is not a fleet function (functions: %s)",
				reactor.Name, reactor.Function, strings.Join(events.Functions, ", ")))
		}
	}

	for _, profile := range manifest.Profiles {
		checkDocument("profile", profile.Name, profile.Document)

		for _, include := range profile.Includes {
			checkInclude(profile.Name, include)
		}
	}

	for _, module := range manifest.Modules {
		checkDocument("module", module.Name, module.Document)
	}

	for _, reactor := range manifest.Reactors {
		checkReactor(reactor)
	}

	// An orchestration step names a fleet function too, and a step that cannot
	// dispatch fails the run partway through rather than at author time.
	for _, orchestration := range manifest.Orchestrations {
		for _, step := range orchestration.Steps {
			if !contains(events.Functions, step.Function) {
				problems = append(problems, fmt.Sprintf("orchestration %q step %q runs function %q, which is not a fleet function (functions: %s)",
					orchestration.Name, step.Name, step.Function, strings.Join(events.Functions, ", ")))
			}
		}
	}

	summary := fmt.Sprintf("valid: %d profiles, %d values, %d modules, %d reactors, %d orchestrations, %d schedules, %d ssh hosts",
		len(manifest.Profiles), len(manifest.Values), len(manifest.Modules),
		len(manifest.Reactors), len(manifest.Orchestrations), len(manifest.Schedules), len(manifest.SSHHosts))
	return summary, problems, warnings, nil
}
