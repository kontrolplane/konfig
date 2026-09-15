// Package config parses declarative HCL configuration documents into resources.
// Documents are evaluated natively by HCL: agent facts, values, and module
// params are exposed as variables, so a config interpolates them with HCL's own
// syntax (`content = "host ${hostname}"`).
package config

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/gohcl"
	"github.com/zclconf/go-cty/cty"
)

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
	Commands      []hclCommand      `hcl:"command,block"`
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
	PkgRepos      []hclPkgRepo      `hcl:"pkgrepo,block"`
	SystemdUnits  []hclSystemdUnit  `hcl:"systemd_unit,block"`
	Beacons       []hclBeacon       `hcl:"beacon,block"`
}

type hclPkgRepo struct {
	Name          string   `hcl:"name,label"`
	Ensure        string   `hcl:"ensure,optional"`
	URI           string   `hcl:"uri,optional"`
	Description   string   `hcl:"description,optional"`
	Suites        []string `hcl:"suites,optional"`
	Components    []string `hcl:"components,optional"`
	Architectures []string `hcl:"architectures,optional"`
	Key           string   `hcl:"key,optional"`
	KeyURL        string   `hcl:"key_url,optional"`
	GPGCheck      *bool    `hcl:"gpg_check,optional"`
	Enabled       *bool    `hcl:"enabled,optional"`
	Refresh       *bool    `hcl:"refresh,optional"`
	Require       []string `hcl:"require,optional"`
	Watch         []string `hcl:"watch,optional"`
	OnChanges     []string `hcl:"on_changes,optional"`
	OnFail        []string `hcl:"on_fail,optional"`
	Creates       string   `hcl:"creates,optional"`
	Unless        string   `hcl:"unless,optional"`
	OnlyIf        string   `hcl:"only_if,optional"`
}

type hclSystemdUnit struct {
	Name         string   `hcl:"name,label"`
	Ensure       string   `hcl:"ensure,optional"`
	Content      string   `hcl:"content,optional"`
	Path         string   `hcl:"path,optional"`
	Enabled      *bool    `hcl:"enabled,optional"`
	State        string   `hcl:"state,optional"`
	DaemonReload *bool    `hcl:"daemon_reload,optional"`
	Require      []string `hcl:"require,optional"`
	Watch        []string `hcl:"watch,optional"`
	OnChanges    []string `hcl:"on_changes,optional"`
	OnFail       []string `hcl:"on_fail,optional"`
	Creates      string   `hcl:"creates,optional"`
	Unless       string   `hcl:"unless,optional"`
	OnlyIf       string   `hcl:"only_if,optional"`
}

type hclBeacon struct {
	Name       string `hcl:"name,label"`
	Type       string `hcl:"type"`
	Path       string `hcl:"path,optional"`
	Service    string `hcl:"service,optional"`
	MountPoint string `hcl:"mount_point,optional"`
	Threshold  int    `hcl:"threshold,optional"`
	Interval   int    `hcl:"interval,optional"`
}

type hclFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Content   string   `hcl:"content,optional"`
	Source    string   `hcl:"source,optional"`
	Render    bool     `hcl:"render,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Mode      string   `hcl:"mode,optional"`
	Owner     string   `hcl:"owner,optional"`
	Group     string   `hcl:"group,optional"`
	Recurse   bool     `hcl:"recurse,optional"`
	Validate  string   `hcl:"validate,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclPackage struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Version   string   `hcl:"version,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclService struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Enabled   *bool    `hcl:"enabled,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclCommand struct {
	Name      string   `hcl:"name,label"`
	Run       string   `hcl:"run"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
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
	OnChanges      []string `hcl:"on_changes,optional"`
	OnFail         []string `hcl:"on_fail,optional"`
	Creates        string   `hcl:"creates,optional"`
	Unless         string   `hcl:"unless,optional"`
	OnlyIf         string   `hcl:"only_if,optional"`
}

type hclGroup struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	GID       string   `hcl:"gid,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclCron struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Command   string   `hcl:"command,optional"`
	Schedule  string   `hcl:"schedule,optional"`
	User      string   `hcl:"user,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclGit struct {
	Name       string   `hcl:"name,label"`
	Repository string   `hcl:"repository"`
	Path       string   `hcl:"path"`
	Revision   string   `hcl:"revision,optional"`
	ForceReset bool     `hcl:"force_reset,optional"`
	Require    []string `hcl:"require,optional"`
	Watch      []string `hcl:"watch,optional"`
	OnChanges  []string `hcl:"on_changes,optional"`
	OnFail     []string `hcl:"on_fail,optional"`
	Creates    string   `hcl:"creates,optional"`
	Unless     string   `hcl:"unless,optional"`
	OnlyIf     string   `hcl:"only_if,optional"`
}

type hclArchive struct {
	Name      string   `hcl:"name,label"`
	Source    string   `hcl:"source"`
	Path      string   `hcl:"path"`
	Sha256    string   `hcl:"sha256,optional"`
	Creates   string   `hcl:"creates,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclSysctl struct {
	Name      string   `hcl:"name,label"`
	Value     string   `hcl:"value"`
	Persist   bool     `hcl:"persist,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclMount struct {
	Name      string   `hcl:"name,label"`
	Device    string   `hcl:"device"`
	FsType    string   `hcl:"fs_type,optional"`
	Options   string   `hcl:"options,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Persist   bool     `hcl:"persist,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclKernelModule struct {
	Name      string   `hcl:"name,label"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclLineInFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Line      string   `hcl:"line,optional"` // optional so `ensure = "absent"` can delete by regexp alone
	Regexp    string   `hcl:"regexp,optional"`
	After     string   `hcl:"after,optional"`
	Before    string   `hcl:"before,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
}

type hclBlockInFile struct {
	Name      string   `hcl:"name,label"`
	Path      string   `hcl:"path"`
	Block     string   `hcl:"block"`
	Marker    string   `hcl:"marker,optional"`
	Ensure    string   `hcl:"ensure,optional"`
	Require   []string `hcl:"require,optional"`
	Watch     []string `hcl:"watch,optional"`
	OnChanges []string `hcl:"on_changes,optional"`
	OnFail    []string `hcl:"on_fail,optional"`
	Creates   string   `hcl:"creates,optional"`
	Unless    string   `hcl:"unless,optional"`
	OnlyIf    string   `hcl:"only_if,optional"`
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

// validate rejects the documents that would converge as something other than
// what they say.
//
// A version on a package being removed reads as "remove this version", which is
// not what happens - the package goes, whatever it was - so the manifest fails
// the sync instead. A line_in_file removal can be expressed by pattern alone
// ("delete any PermitRootLogin directive"); everything else needs the line it
// declares, and the patterns are compiled here so a typo is caught by `konfig
// validate` at author time rather than on every agent at converge time.
//
// A pkgrepo name becomes a filename on every distro konfig supports
// (sources.list.d/<name>.sources, yum.repos.d/<name>.repo), so a name with a
// separator would write outside the directory it belongs in. A repository whose
// signatures are checked against a key nothing supplies breaks `apt-get update`
// on the whole fleet at once, and failing here rather than on every host is the
// point: the fix is one line in the document rather than a converge report per
// agent. A systemd unit konfig is asked to remove, but whose path it would have
// to guess from a name it does not write, is the one case where the default path
// is not safe to act on, so removal needs the content konfig wrote or an
// explicit path.
func validate(state types.DesiredState) error {

	for _, file := range state.Files {
		if file.Path == "" {
			return fmt.Errorf("file resource %q is missing a path", file.Name)
		}
		if file.Render && file.Source == "" {
			return fmt.Errorf("file resource %q sets render but has no source to render", file.Name)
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
		if pkg.Version != "" && pkg.Ensure == "absent" {
			return fmt.Errorf("package resource %q sets both version %q and ensure absent: a removal takes no version", pkg.Name, pkg.Version)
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
		if git.Repository == "" || git.Path == "" {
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
		if line.Path == "" {
			return fmt.Errorf("line_in_file resource %q needs a path", line.Name)
		}
		if line.Line == "" && !(line.Ensure == "absent" && line.Regexp != "") {
			return fmt.Errorf("line_in_file resource %q needs a line", line.Name)
		}
		for field, pattern := range map[string]string{"regexp": line.Regexp, "after": line.After, "before": line.Before} {
			if pattern == "" {
				continue
			}
			if _, err := regexp.Compile(pattern); err != nil {
				return fmt.Errorf("line_in_file resource %q has an invalid %s pattern %q: %w", line.Name, field, pattern, err)
			}
		}
		if line.After != "" && line.Before != "" {
			return fmt.Errorf("line_in_file resource %q sets both after and before (pick one insert anchor)", line.Name)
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

	for _, repo := range state.PkgRepos {
		if err := ensurePresentAbsent("pkgrepo", repo.Name, repo.Ensure); err != nil {
			return err
		}
		if strings.ContainsAny(repo.Name, "/\\") || repo.Name == "." || repo.Name == ".." {
			return fmt.Errorf("pkgrepo resource %q has a name that is not a valid filename: it becomes sources.list.d/<name>.sources on apt and yum.repos.d/<name>.repo on rpm hosts", repo.Name)
		}
		if repo.Ensure == "absent" {
			continue
		}
		if repo.URI == "" {
			return fmt.Errorf("pkgrepo resource %q needs a uri", repo.Name)
		}
		if repo.Key != "" && repo.KeyURL != "" {
			return fmt.Errorf("pkgrepo resource %q sets both key and key_url (pick one source for the signing key)", repo.Name)
		}
		if repo.Checked() && repo.Key == "" && repo.KeyURL == "" {
			return fmt.Errorf("pkgrepo resource %q verifies signatures but declares no key or key_url: supply one, or set gpg_check = false to opt out deliberately", repo.Name)
		}
	}

	for _, unit := range state.SystemdUnits {
		if err := ensurePresentAbsent("systemd_unit", unit.Name, unit.Ensure); err != nil {
			return err
		}
		if unit.State != "" && unit.State != "started" && unit.State != "stopped" {
			return fmt.Errorf("systemd_unit resource %q has invalid state %q (want started or stopped)", unit.Name, unit.State)
		}
		if unit.Ensure == "present" && unit.Content == "" && unit.Enabled == nil && unit.State == "" {
			return fmt.Errorf("systemd_unit resource %q declares nothing to converge: give it content, enabled, or state", unit.Name)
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
			if beacon.MountPoint == "" {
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

// parseHCL decodes one document into a desired state.
//
// Facts, value and params are exposed as HCL variables, so the document
// interpolates them natively (`content = "host ${hostname}"`).
//
// Guards need care about which layer evaluates them. A `command`'s stay on the
// resource rather than moving to Requisites, since it has evaluated its own
// since before they were hoisted and setting both would run each guard command
// twice per converge. An `archive`'s own `creates` guards extraction
// specifically, the stamp it writes, so it stays with the applier, while
// unless and only_if are the hoisted pair the runner evaluates.
func parseHCL(data []byte, vars map[string]any) (types.DesiredState, error) {

	// The syntax tree and the reference scan come from the cache: both depend
	// only on the document, and both used to be redone for every host that
	// matched the profile - twice over, since the reference scan parsed the same
	// bytes that hclsimple.Decode was about to parse again.
	parsed := parseDocument(data)
	if parsed.diagnostic != nil {
		return types.DesiredState{}, parsed.diagnostic
	}

	var root hclRoot
	if diagnostics := gohcl.DecodeBody(parsed.body, evalContext(vars, parsed.references), &root); diagnostics.HasErrors() {
		return types.DesiredState{}, diagnostics
	}

	var state types.DesiredState

	for _, block := range root.Files {
		file := types.File{
			Name:       block.Name,
			Path:       block.Path,
			Content:    block.Content,
			Source:     block.Source,
			Render:     block.Render,
			Ensure:     orDefault(block.Ensure, defaultFileEnsure),
			Mode:       block.Mode,
			Owner:      block.Owner,
			Group:      block.Group,
			Recurse:    block.Recurse,
			Validate:   block.Validate,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		}
		state.Files = append(state.Files, file)
	}

	for _, block := range root.Packages {
		pkg := types.Package{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPackageEnsure),
			Version:    block.Version,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		}
		state.Packages = append(state.Packages, pkg)
	}

	for _, block := range root.Services {
		service := types.Service{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultServiceEnsure),
			Enabled:    block.Enabled,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		}
		state.Services = append(state.Services, service)
	}

	for _, block := range root.Commands {
		// The guards go into Requisites like every other kind's, rather than into
		// fields of their own. types.Command used to declare a second copy at
		// depth zero that shadowed these, and this literal filled *those* while
		// passing empty strings here - so the guard set the runner reads was
		// always empty for a command, and only applyCommandResource's own
		// duplicate of the logic kept the verdict right.
		command := types.Command{
			Name:       block.Name,
			Run:        block.Run,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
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
			// requisitesOf like every other kind, rather than a hand-built
			// Requisites. This was the one decoder of sixteen that built its own,
			// and it dropped four fields the block accepts: on_fail, creates,
			// unless and only_if parsed cleanly, validated cleanly, and were then
			// silently ignored - so a `user` guarded with `unless` ran on every
			// converge and a rollback handler hung off one never fired.
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Groups {
		state.Groups = append(state.Groups, types.Group{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			GID:        block.GID,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Crons {
		state.Crons = append(state.Crons, types.Cron{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Command:    block.Command,
			Schedule:   block.Schedule,
			User:       block.User,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Gits {
		state.Gits = append(state.Gits, types.Git{
			Name:       block.Name,
			Repository: block.Repository,
			Path:       block.Path,
			Revision:   block.Revision,
			ForceReset: block.ForceReset,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Archives {
		state.Archives = append(state.Archives, types.Archive{
			Name:       block.Name,
			Source:     block.Source,
			Path:       block.Path,
			Sha256:     block.Sha256,
			Creates:    block.Creates,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, "", block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Sysctls {
		state.Sysctls = append(state.Sysctls, types.Sysctl{
			Name:       block.Name,
			Value:      block.Value,
			Persist:    block.Persist,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Mounts {
		state.Mounts = append(state.Mounts, types.Mount{
			Name:       block.Name,
			Device:     block.Device,
			FsType:     block.FsType,
			Options:    block.Options,
			Ensure:     orDefault(block.Ensure, defaultMountEnsure),
			Persist:    block.Persist,
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.KernelModules {
		state.KernelModules = append(state.KernelModules, types.KernelModule{
			Name:       block.Name,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Lines {
		state.Lines = append(state.Lines, types.LineInFile{
			Name:       block.Name,
			Path:       block.Path,
			Line:       block.Line,
			Regexp:     block.Regexp,
			After:      block.After,
			Before:     block.Before,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Blocks {
		state.Blocks = append(state.Blocks, types.BlockInFile{
			Name:       block.Name,
			Path:       block.Path,
			Block:      block.Block,
			Marker:     block.Marker,
			Ensure:     orDefault(block.Ensure, defaultPresentEnsure),
			Requisites: requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.PkgRepos {
		state.PkgRepos = append(state.PkgRepos, types.PkgRepo{
			Name:          block.Name,
			Ensure:        orDefault(block.Ensure, defaultPresentEnsure),
			URI:           block.URI,
			Description:   block.Description,
			Suites:        block.Suites,
			Components:    block.Components,
			Architectures: block.Architectures,
			Key:           block.Key,
			KeyURL:        block.KeyURL,
			GPGCheck:      block.GPGCheck,
			Enabled:       block.Enabled,
			Refresh:       block.Refresh,
			Requisites:    requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.SystemdUnits {
		state.SystemdUnits = append(state.SystemdUnits, types.SystemdUnit{
			Name:         block.Name,
			Ensure:       orDefault(block.Ensure, defaultPresentEnsure),
			Content:      block.Content,
			Path:         block.Path,
			Enabled:      block.Enabled,
			State:        block.State,
			DaemonReload: block.DaemonReload,
			Requisites:   requisitesOf(block.Require, block.Watch, block.OnChanges, block.OnFail, block.Creates, block.Unless, block.OnlyIf),
		})
	}

	for _, block := range root.Beacons {
		state.Beacons = append(state.Beacons, types.Beacon{
			Name:       block.Name,
			Type:       block.Type,
			Path:       block.Path,
			Service:    block.Service,
			MountPoint: block.MountPoint,
			Threshold:  block.Threshold,
			Interval:   block.Interval,
		})
	}

	return state, nil
}

// evalContext turns the variable map into an HCL evaluation context so a
// document can reference facts, values, and params by name (`hostname`,
// `value.env`, `params.port`).
//
// References win over a same-named variable: the resource kinds are a
// fixed, known set, and a fact called "package" would otherwise make every
// reference in the document resolve to the wrong thing. The quoted form
// still works for anyone who has such a fact.
func evalContext(vars map[string]any, references map[string]cty.Value) *hcl.EvalContext {

	variables := make(map[string]cty.Value, len(vars)+len(references))
	for key, value := range vars {
		variables[key] = ctyValue(value)
	}
	for kind, value := range references {
		variables[kind] = value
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

// requisitesOf gathers the ordering and guard fields every resource kind
// declares, so adding one is a change here rather than in fifteen literals.
func requisitesOf(require, watch, onChanges, onFail []string, creates, unless, onlyIf string) types.Requisites {
	return types.Requisites{
		Require:   require,
		Watch:     watch,
		OnChanges: onChanges,
		OnFail:    onFail,
		Creates:   creates,
		Unless:    unless,
		OnlyIf:    onlyIf,
	}
}
