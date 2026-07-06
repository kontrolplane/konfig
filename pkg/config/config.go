// Package config parses declarative configuration documents into resources.
// Two formats are supported: HCL (docker-bake style blocks) and YAML rendered
// through Jinja first, which keeps salt-style templated configs working.
package config

import (
	"fmt"
	"sort"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2/hclsimple"
	"github.com/nikolalohinski/gonja/v2"
	"github.com/nikolalohinski/gonja/v2/exec"
	"gopkg.in/yaml.v3"
)

const (
	FormatHCL  = "hcl"
	FormatYAML = "yaml"

	defaultPackageEnsure = "present"
	defaultServiceEnsure = "running"
)

type hclRoot struct {
	Files    []hclFile    `hcl:"file,block"`
	Packages []hclPackage `hcl:"package,block"`
	Services []hclService `hcl:"service,block"`
}

type hclFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Content   string   `hcl:"content"`
	Mode      string   `hcl:"mode,optional"`
	Owner     string   `hcl:"owner,optional"`
	Group     string   `hcl:"group,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclPackage struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclService struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type yamlRoot struct {
	Files    map[string]types.File    `yaml:"files"`
	Packages map[string]types.Package `yaml:"packages"`
	Services map[string]types.Service `yaml:"services"`
}

// Parse converts a configuration document in the given format into a desired
// state. The vars map is exposed to Jinja templates in YAML documents (agent
// facts and operator-supplied variables); HCL documents ignore it.
func Parse(data []byte, format string, vars map[string]any) (types.DesiredState, error) {

	var state types.DesiredState
	var err error

	switch format {
	case FormatHCL:
		state, err = parseHCL(data, vars)
	case FormatYAML:
		state, err = parseYAML(data, vars)
	default:
		return types.DesiredState{}, fmt.Errorf("unknown format %q (supported: %s, %s)", format, FormatHCL, FormatYAML)
	}
	if err != nil {
		return types.DesiredState{}, err
	}

	err = validate(state)
	if err != nil {
		return types.DesiredState{}, err
	}

	return state, nil
}

func validate(state types.DesiredState) error {

	for _, file := range state.Files {
		if file.Path == "" {
			return fmt.Errorf("file resource %q is missing a path", file.Name)
		}
	}

	for _, pkg := range state.Packages {
		if pkg.Ensure != "present" && pkg.Ensure != "absent" {
			return fmt.Errorf("package resource %q has invalid ensure %q (want present or absent)", pkg.Name, pkg.Ensure)
		}
	}

	for _, service := range state.Services {
		if service.Ensure != "running" && service.Ensure != "stopped" {
			return fmt.Errorf("service resource %q has invalid ensure %q (want running or stopped)", service.Name, service.Ensure)
		}
	}

	return nil
}

func parseHCL(data []byte, vars map[string]any) (types.DesiredState, error) {

	// HCL is Jinja-rendered first (like YAML), so facts, value, and module
	// params work in HCL documents too. HCL has no `{{ }}` syntax of its own,
	// so this cannot collide with real HCL.
	rendered, err := renderTemplate(data, vars)
	if err != nil {
		return types.DesiredState{}, err
	}

	var root hclRoot
	err = hclsimple.Decode("config.hcl", rendered, nil, &root)
	if err != nil {
		return types.DesiredState{}, err
	}

	var state types.DesiredState

	for _, block := range root.Files {
		file := types.File{
			Name:       block.Name,
			Path:       block.Path,
			Content:    block.Content,
			Mode:       block.Mode,
			Owner:      block.Owner,
			Group:      block.Group,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		}
		state.Files = append(state.Files, file)
	}

	for _, block := range root.Packages {
		pkg := types.Package{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPackageEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		}
		state.Packages = append(state.Packages, pkg)
	}

	for _, block := range root.Services {
		service := types.Service{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultServiceEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		}
		state.Services = append(state.Services, service)
	}

	return state, nil
}

// renderTemplate runs a document through Jinja with the given variables.
func renderTemplate(data []byte, vars map[string]any) ([]byte, error) {

	template, err := gonja.FromBytes(data)
	if err != nil {
		return nil, fmt.Errorf("parsing jinja template: %w", err)
	}

	if vars == nil {
		vars = map[string]any{}
	}

	rendered, err := template.ExecuteToBytes(exec.NewContext(vars))
	if err != nil {
		return nil, fmt.Errorf("rendering jinja template: %w", err)
	}

	return rendered, nil
}

func parseYAML(data []byte, vars map[string]any) (types.DesiredState, error) {

	rendered, err := renderTemplate(data, vars)
	if err != nil {
		return types.DesiredState{}, err
	}

	var root yamlRoot
	err = yaml.Unmarshal(rendered, &root)
	if err != nil {
		return types.DesiredState{}, err
	}

	var state types.DesiredState

	for name, file := range root.Files {
		file.Name = name
		state.Files = append(state.Files, file)
	}

	for name, pkg := range root.Packages {
		pkg.Name = name
		pkg.Ensure = orDefault(pkg.Ensure, defaultPackageEnsure)
		state.Packages = append(state.Packages, pkg)
	}

	for name, service := range root.Services {
		service.Name = name
		service.Ensure = orDefault(service.Ensure, defaultServiceEnsure)
		state.Services = append(state.Services, service)
	}

	// YAML maps iterate in random order; sort each kind for deterministic tasks.
	sort.Slice(state.Files, func(i, j int) bool { return state.Files[i].Name < state.Files[j].Name })
	sort.Slice(state.Packages, func(i, j int) bool { return state.Packages[i].Name < state.Packages[j].Name })
	sort.Slice(state.Services, func(i, j int) bool { return state.Services[i].Name < state.Services[j].Name })

	return state, nil
}

// orDefault returns value when non-empty, otherwise fallback.
func orDefault(value, fallback string) string {

	if value == "" {
		return fallback
	}

	return value
}
