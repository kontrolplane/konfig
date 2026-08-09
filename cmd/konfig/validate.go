package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/config"
)

// cmdValidate validates a config repo locally: the manifest (which itself
// rejects duplicate names, bad reactor actions, bad cron expressions, and
// dangling schedule/step references), every document (parsed with placeholder
// variables), include references, and konfig:// sources against files/. No
// controlplane is needed, so it runs in CI on config-repo pull requests.
func cmdValidate(args []string) error {

	fs := flag.NewFlagSet("validate", flag.ExitOnError)
	dir := fs.String("d", ".", "config repository directory")
	fs.Parse(args)

	summary, problems, err := validateRepo(*dir)
	if err != nil {
		return err
	}

	for _, problem := range problems {
		fmt.Fprintln(os.Stderr, "problem:", problem)
	}
	if len(problems) > 0 {
		return fmt.Errorf("%d problem(s) in %s", len(problems), *dir)
	}

	fmt.Println(summary)
	return nil
}

// validateRepo checks one config repo and returns a summary plus the list of
// problems found. A manifest that fails to parse is returned as the error (the
// same condition that would fail a controlplane sync).
func validateRepo(dir string) (string, []string, error) {

	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return "", nil, err
	}
	if !found {
		return "", nil, fmt.Errorf("no %s found in %s", config.ManifestFile, dir)
	}

	problems := []string{}

	modules := map[string]bool{}
	for _, module := range manifest.Modules {
		modules[module.Name] = true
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
	}

	for _, profile := range manifest.Profiles {
		checkDocument("profile", profile.Name, profile.Document)

		for _, include := range profile.Includes {
			if !modules[include.Module] {
				problems = append(problems, fmt.Sprintf("profile %q includes unknown module %q", profile.Name, include.Module))
			}
		}
	}

	for _, module := range manifest.Modules {
		checkDocument("module", module.Name, module.Document)
	}

	summary := fmt.Sprintf("valid: %d profiles, %d values, %d modules, %d reactors, %d orchestrations, %d schedules, %d ssh hosts",
		len(manifest.Profiles), len(manifest.Values), len(manifest.Modules),
		len(manifest.Reactors), len(manifest.Orchestrations), len(manifest.Schedules), len(manifest.SSHHosts))
	return summary, problems, nil
}
