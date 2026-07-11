// Package config parses declarative HCL configuration documents into resources.
// Documents are evaluated natively by HCL: agent facts, values, and module
// params are exposed as variables, so a config interpolates them with HCL's own
// syntax (`content = "host ${hostname}"`).
package config

import (
	"fmt"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclsimple"
	"github.com/zclconf/go-cty/cty"
)

// FormatHCL is the only supported configuration format.
const FormatHCL = "hcl"

const (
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
	Beacons       []hclBeacon       `hcl:"beacon,block"`
}

type hclBeacon struct {
	Name       string `hcl:"name,label"`
	Type       string `hcl:"type"`
	Path       string `hcl:"path,optional"`
	Service    string `hcl:"service,optional"`
	Mountpoint string `hcl:"mountpoint,optional"`
	Threshold  int    `hcl:"threshold,optional"`
	Interval   int    `hcl:"interval,optional"`
}

type hclFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Content   string   `hcl:"content,optional"`
	Source    string   `hcl:"source,optional"`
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

// Parse converts an HCL configuration document into a desired state. The vars
// map (agent facts, the merged `value` data, module `params`, and operator vars)
// is exposed to the document as HCL variables.
func Parse(data []byte, vars map[string]any) (types.DesiredState, error) {

	state, err := parseHCL(data, vars)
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

	for _, beacon := range state.Beacons {
		switch beacon.Type {
		case "file":
			if beacon.Path == "" {
				return fmt.Errorf("beacon %q (file) needs a path", beacon.Name)
			}
		case "service":
			if beacon.Service == "" {
				return fmt.Errorf("beacon %q (service) needs a service", beacon.Name)
			}
		case "disk":
			if beacon.Mountpoint == "" {
				return fmt.Errorf("beacon %q (disk) needs a mountpoint", beacon.Name)
			}
			if beacon.Threshold <= 0 || beacon.Threshold > 100 {
				return fmt.Errorf("beacon %q (disk) needs a threshold between 1 and 100", beacon.Name)
			}
		default:
			return fmt.Errorf("beacon %q has invalid type %q (want file, service, or disk)", beacon.Name, beacon.Type)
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

	// Facts, value, and params are exposed as HCL variables, so the document
	// interpolates them natively (`content = "host ${hostname}"`).
	var root hclRoot
	err := hclsimple.Decode("config.hcl", data, evalContext(vars), &root)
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

	for _, block := range root.Beacons {
		state.Beacons = append(state.Beacons, types.Beacon{
			Name:       block.Name,
			Type:       block.Type,
			Path:       block.Path,
			Service:    block.Service,
			Mountpoint: block.Mountpoint,
			Threshold:  block.Threshold,
			Interval:   block.Interval,
		})
	}

	return state, nil
}

// evalContext turns the variable map into an HCL evaluation context so a
// document can reference facts, values, and params by name (`hostname`,
// `value.env`, `params.port`).
func evalContext(vars map[string]any) *hcl.EvalContext {

	variables := make(map[string]cty.Value, len(vars))
	for key, value := range vars {
		variables[key] = ctyValue(value)
	}

	return &hcl.EvalContext{Variables: variables}
}

// ctyValue converts a template variable into an HCL value. Strings become
// strings; maps become objects (so `value.env` and `params.port` work).
func ctyValue(value any) cty.Value {

	switch typed := value.(type) {
	case string:
		return cty.StringVal(typed)
	case bool:
		return cty.BoolVal(typed)
	case map[string]string:
		if len(typed) == 0 {
			return cty.EmptyObjectVal
		}
		object := make(map[string]cty.Value, len(typed))
		for key, inner := range typed {
			object[key] = cty.StringVal(inner)
		}
		return cty.ObjectVal(object)
	case map[string]any:
		if len(typed) == 0 {
			return cty.EmptyObjectVal
		}
		object := make(map[string]cty.Value, len(typed))
		for key, inner := range typed {
			object[key] = ctyValue(inner)
		}
		return cty.ObjectVal(object)
	default:
		return cty.StringVal(fmt.Sprint(typed))
	}
}

// orDefault returns value when non-empty, otherwise fallback.
func orDefault(value, fallback string) string {

	if value == "" {
		return fallback
	}

	return value
}
