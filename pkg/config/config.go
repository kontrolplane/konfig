// Package config parses declarative configuration documents into resources.
// Two formats are supported: HCL (docker-bake style blocks) and YAML rendered
// through Jinja first, which keeps templated configs working.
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
	defaultFileEnsure    = "file"
	defaultMountEnsure   = "mounted"
	// present/absent resources all default to present.
	defaultPresentEnsure = "present"
)

type hclRoot struct {
	Files         []hclFile         `hcl:"file,block"`
	Packages      []hclPackage      `hcl:"package,block"`
	Services      []hclService      `hcl:"service,block"`
	Commands      []hclCommand      `hcl:"cmd,block"`
	Users         []hclUser         `hcl:"user,block"`
	Groups        []hclGroup        `hcl:"group,block"`
	Crons         []hclCron         `hcl:"cron,block"`
	Gits          []hclGit          `hcl:"git,block"`
	Archives      []hclArchive      `hcl:"archive,block"`
	Sysctls       []hclSysctl       `hcl:"sysctl,block"`
	Mounts        []hclMount        `hcl:"mount,block"`
	KernelModules []hclKernelModule `hcl:"kernel_module,block"`
	Lines         []hclLineInFile   `hcl:"line_in_file,block"`
	Blocks        []hclBlockInFile  `hcl:"block_in_file,block"`
}

type hclFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Content   string   `hcl:"content,optional"`
	Source    string   `hcl:"source,optional"`
	Template  bool     `hcl:"template,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Mode      string   `hcl:"mode,optional"`
	Owner     string   `hcl:"owner,optional"`
	Group     string   `hcl:"group,optional"`
	Recurse   bool     `hcl:"recurse,optional"`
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

type hclCommand struct {
	Name      string   `hcl:"name,label"`
	Run       string   `hcl:"run"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	Onlyif    string   `hcl:"onlyif,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclUser struct {
	Name           string   `hcl:"name,label"`
	Ensure         string   `hcl:"ensure,optional"`
	UID            string   `hcl:"uid,optional"`
	GID            string   `hcl:"gid,optional"`
	Shell          string   `hcl:"shell,optional"`
	Home           string   `hcl:"home,optional"`
	AuthorizedKeys []string `hcl:"authorized_keys,optional"`
	Require        []string `hcl:"require,optional"`
	Watch          []string `hcl:"watch,optional"`
	Onchanges      []string `hcl:"onchanges,optional"`
}

type hclGroup struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	GID       string   `hcl:"gid,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclCron struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Command   string   `hcl:"command,optional"`
	Schedule  string   `hcl:"schedule,optional"`
	User      string   `hcl:"user,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclGit struct {
	Name      string   `hcl:"name,label"`
	Repo      string   `hcl:"repo"`
	Path      string   `hcl:"path"`
	Rev       string   `hcl:"rev,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclArchive struct {
	Name      string   `hcl:"name,label"`
	Source    string   `hcl:"source"`
	Path      string   `hcl:"path"`
	Sha256    string   `hcl:"sha256,optional"`
	Creates   string   `hcl:"creates,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclSysctl struct {
	Name      string   `hcl:"name,label"`
	Value     string   `hcl:"value"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclMount struct {
	Name      string   `hcl:"name,label"`
	Device    string   `hcl:"device"`
	Fstype    string   `hcl:"fstype,optional"`
	Options   string   `hcl:"options,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclKernelModule struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclLineInFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Line      string   `hcl:"line"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type hclBlockInFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Block     string   `hcl:"block"`
	Marker    string   `hcl:"marker,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	Onchanges []string `hcl:"onchanges,optional"`
}

type yamlRoot struct {
	Files         map[string]types.File         `yaml:"files"`
	Packages      map[string]types.Package      `yaml:"packages"`
	Services      map[string]types.Service      `yaml:"services"`
	Commands      map[string]types.Command      `yaml:"commands"`
	Users         map[string]types.UserAccount  `yaml:"users"`
	Groups        map[string]types.Group        `yaml:"groups"`
	Crons         map[string]types.Cron         `yaml:"crons"`
	Gits          map[string]types.Git          `yaml:"gits"`
	Archives      map[string]types.Archive      `yaml:"archives"`
	Sysctls       map[string]types.Sysctl       `yaml:"sysctls"`
	Mounts        map[string]types.Mount        `yaml:"mounts"`
	KernelModules map[string]types.KernelModule `yaml:"kernel_modules"`
	Lines         map[string]types.LineInFile   `yaml:"lines"`
	Blocks        map[string]types.BlockInFile  `yaml:"blocks"`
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
		switch file.Ensure {
		case "file", "directory", "absent":
		case "symlink":
			if file.Content == "" {
				return fmt.Errorf("file resource %q is a symlink but has no content (link target)", file.Name)
			}
		default:
			return fmt.Errorf("file resource %q has invalid ensure %q (want file, directory, symlink, or absent)", file.Name, file.Ensure)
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

	for _, command := range state.Commands {
		if command.Run == "" {
			return fmt.Errorf("cmd resource %q is missing a run command", command.Name)
		}
	}

	for _, user := range state.Users {
		if err := ensurePresentAbsent("user", user.Name, user.Ensure); err != nil {
			return err
		}
	}

	for _, group := range state.Groups {
		if err := ensurePresentAbsent("group", group.Name, group.Ensure); err != nil {
			return err
		}
	}

	for _, cron := range state.Crons {
		if err := ensurePresentAbsent("cron", cron.Name, cron.Ensure); err != nil {
			return err
		}
		if cron.Ensure == "present" && (cron.Command == "" || cron.Schedule == "") {
			return fmt.Errorf("cron resource %q needs a command and a schedule", cron.Name)
		}
	}

	for _, git := range state.Gits {
		if git.Repo == "" || git.Path == "" {
			return fmt.Errorf("git resource %q needs a repo and a path", git.Name)
		}
	}

	for _, archive := range state.Archives {
		if archive.Source == "" || archive.Path == "" {
			return fmt.Errorf("archive resource %q needs a source and a path", archive.Name)
		}
	}

	for _, sysctl := range state.Sysctls {
		if sysctl.Value == "" {
			return fmt.Errorf("sysctl resource %q is missing a value", sysctl.Name)
		}
	}

	for _, mount := range state.Mounts {
		if mount.Ensure != "mounted" && mount.Ensure != "unmounted" {
			return fmt.Errorf("mount resource %q has invalid ensure %q (want mounted or unmounted)", mount.Name, mount.Ensure)
		}
		if mount.Ensure == "mounted" && mount.Device == "" {
			return fmt.Errorf("mount resource %q needs a device", mount.Name)
		}
	}

	for _, module := range state.KernelModules {
		if err := ensurePresentAbsent("kernel_module", module.Name, module.Ensure); err != nil {
			return err
		}
	}

	for _, line := range state.Lines {
		if err := ensurePresentAbsent("line_in_file", line.Name, line.Ensure); err != nil {
			return err
		}
		if line.Path == "" || line.Line == "" {
			return fmt.Errorf("line_in_file resource %q needs a path and a line", line.Name)
		}
	}

	for _, block := range state.Blocks {
		if err := ensurePresentAbsent("block_in_file", block.Name, block.Ensure); err != nil {
			return err
		}
		if block.Path == "" || block.Block == "" {
			return fmt.Errorf("block_in_file resource %q needs a path and a block", block.Name)
		}
	}

	return nil
}

// ensurePresentAbsent validates the common present/absent ensure field.
func ensurePresentAbsent(kind, name, ensure string) error {
	if ensure != "present" && ensure != "absent" {
		return fmt.Errorf("%s resource %q has invalid ensure %q (want present or absent)", kind, name, ensure)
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
			Source:     block.Source,
			Template:   block.Template,
			Ensure:     orDefault(block.Ensure, defaultFileEnsure),
			Mode:       block.Mode,
			Owner:      block.Owner,
			Group:      block.Group,
			Recurse:    block.Recurse,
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

	for _, block := range root.Commands {
		command := types.Command{
			Name:       block.Name,
			Run:        block.Run,
			Creates:    block.Creates,
			Unless:     block.Unless,
			Onlyif:     block.Onlyif,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		}
		state.Commands = append(state.Commands, command)
	}

	for _, block := range root.Users {
		state.Users = append(state.Users, types.UserAccount{
			Name:           block.Name,
			Ensure:         orDefault(block.Ensure, defaultPresentEnsure),
			UID:            block.UID,
			GID:            block.GID,
			Shell:          block.Shell,
			Home:           block.Home,
			AuthorizedKeys: block.AuthorizedKeys,
			Requisites:     types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Groups {
		state.Groups = append(state.Groups, types.Group{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			GID:        block.GID,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Crons {
		state.Crons = append(state.Crons, types.Cron{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Command:    block.Command,
			Schedule:   block.Schedule,
			User:       block.User,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Gits {
		state.Gits = append(state.Gits, types.Git{
			Name:       block.Name,
			Repo:       block.Repo,
			Path:       block.Path,
			Rev:        block.Rev,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Archives {
		state.Archives = append(state.Archives, types.Archive{
			Name:       block.Name,
			Source:     block.Source,
			Path:       block.Path,
			Sha256:     block.Sha256,
			Creates:    block.Creates,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Sysctls {
		state.Sysctls = append(state.Sysctls, types.Sysctl{
			Name:       block.Name,
			Value:      block.Value,
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Mounts {
		state.Mounts = append(state.Mounts, types.Mount{
			Name:       block.Name,
			Device:     block.Device,
			Fstype:     block.Fstype,
			Options:    block.Options,
			Ensure:     orDefault(block.Ensure, defaultMountEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.KernelModules {
		state.KernelModules = append(state.KernelModules, types.KernelModule{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Lines {
		state.Lines = append(state.Lines, types.LineInFile{
			Name:       block.Name,
			Path:       block.Path,
			Line:       block.Line,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	for _, block := range root.Blocks {
		state.Blocks = append(state.Blocks, types.BlockInFile{
			Name:       block.Name,
			Path:       block.Path,
			Block:      block.Block,
			Marker:     block.Marker,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: types.Requisites{Require: block.Require, Watch: block.Watch, Onchanges: block.Onchanges},
		})
	}

	return state, nil
}

// RenderTemplate runs arbitrary content through Jinja with the given variables.
// It backs server-side rendering of sourced files (a `file` with template = true).
func RenderTemplate(data []byte, vars map[string]any) ([]byte, error) {
	return renderTemplate(data, vars)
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
		file.Ensure = orDefault(file.Ensure, defaultFileEnsure)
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

	for name, command := range root.Commands {
		command.Name = name
		state.Commands = append(state.Commands, command)
	}

	for name, user := range root.Users {
		user.Name = name
		user.Ensure = orDefault(user.Ensure, defaultPresentEnsure)
		state.Users = append(state.Users, user)
	}

	for name, group := range root.Groups {
		group.Name = name
		group.Ensure = orDefault(group.Ensure, defaultPresentEnsure)
		state.Groups = append(state.Groups, group)
	}

	for name, cron := range root.Crons {
		cron.Name = name
		cron.Ensure = orDefault(cron.Ensure, defaultPresentEnsure)
		state.Crons = append(state.Crons, cron)
	}

	for name, git := range root.Gits {
		git.Name = name
		state.Gits = append(state.Gits, git)
	}

	for name, archive := range root.Archives {
		archive.Name = name
		state.Archives = append(state.Archives, archive)
	}

	for name, sysctl := range root.Sysctls {
		sysctl.Name = name
		state.Sysctls = append(state.Sysctls, sysctl)
	}

	for name, mount := range root.Mounts {
		mount.Name = name
		mount.Ensure = orDefault(mount.Ensure, defaultMountEnsure)
		state.Mounts = append(state.Mounts, mount)
	}

	for name, module := range root.KernelModules {
		module.Name = name
		module.Ensure = orDefault(module.Ensure, defaultPresentEnsure)
		state.KernelModules = append(state.KernelModules, module)
	}

	for name, line := range root.Lines {
		line.Name = name
		line.Ensure = orDefault(line.Ensure, defaultPresentEnsure)
		state.Lines = append(state.Lines, line)
	}

	for name, block := range root.Blocks {
		block.Name = name
		block.Ensure = orDefault(block.Ensure, defaultPresentEnsure)
		state.Blocks = append(state.Blocks, block)
	}

	// YAML maps iterate in random order; sort each kind for deterministic tasks.
	sort.Slice(state.Files, func(i, j int) bool { return state.Files[i].Name < state.Files[j].Name })
	sort.Slice(state.Packages, func(i, j int) bool { return state.Packages[i].Name < state.Packages[j].Name })
	sort.Slice(state.Services, func(i, j int) bool { return state.Services[i].Name < state.Services[j].Name })
	sort.Slice(state.Commands, func(i, j int) bool { return state.Commands[i].Name < state.Commands[j].Name })
	sort.Slice(state.Users, func(i, j int) bool { return state.Users[i].Name < state.Users[j].Name })
	sort.Slice(state.Groups, func(i, j int) bool { return state.Groups[i].Name < state.Groups[j].Name })
	sort.Slice(state.Crons, func(i, j int) bool { return state.Crons[i].Name < state.Crons[j].Name })
	sort.Slice(state.Gits, func(i, j int) bool { return state.Gits[i].Name < state.Gits[j].Name })
	sort.Slice(state.Archives, func(i, j int) bool { return state.Archives[i].Name < state.Archives[j].Name })
	sort.Slice(state.Sysctls, func(i, j int) bool { return state.Sysctls[i].Name < state.Sysctls[j].Name })
	sort.Slice(state.Mounts, func(i, j int) bool { return state.Mounts[i].Name < state.Mounts[j].Name })
	sort.Slice(state.KernelModules, func(i, j int) bool { return state.KernelModules[i].Name < state.KernelModules[j].Name })
	sort.Slice(state.Lines, func(i, j int) bool { return state.Lines[i].Name < state.Lines[j].Name })
	sort.Slice(state.Blocks, func(i, j int) bool { return state.Blocks[i].Name < state.Blocks[j].Name })

	return state, nil
}

// orDefault returns value when non-empty, otherwise fallback.
func orDefault(value, fallback string) string {

	if value == "" {
		return fallback
	}

	return value
}
