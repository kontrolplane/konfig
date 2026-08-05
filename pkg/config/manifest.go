package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2/hclsimple"
)

// ManifestFile is the well-known manifest at the root of a config repo. It
// declares the org's profiles, values, and modules; the git source reconciles
// the org to match it.
const ManifestFile = "konfig.hcl"

// Manifest is a config repo's declared profiles, values, and modules, parsed
// from konfig.hcl. Ids and organisation are assigned by the controlplane at
// reconcile time, so they are absent here.
type Manifest struct {
	Profiles []types.Profile
	Values   []types.Value
	Modules  []types.Module
}

// hclManifest mirrors konfig.hcl. Selectors and includes are expressed as
// nested blocks that map one-to-one onto the existing types, so no new concept
// is introduced: a profile's document is a path (resolved against the repo),
// keeping resource HCL in its own highlighted, per-agent-rendered file.
type hclManifest struct {
	Profiles []hclManifestProfile `hcl:"profile,block"`
	Values   []hclManifestValue   `hcl:"value,block"`
	Modules  []hclManifestModule  `hcl:"module,block"`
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

	var root hclManifest
	if err := hclsimple.DecodeFile(path, nil, &root); err != nil {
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

	return manifest, true, nil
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
