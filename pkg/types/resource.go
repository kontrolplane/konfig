package types

import "strings"

// Requisites are cross-resource dependencies, referencing resources by id
// ("<type>.<name>", e.g. "package.nginx"). Require orders this resource after
// the named ones and skips it if they fail; Watch also triggers a refresh, so a
// service restarts when a watched resource changed; OnChanges and OnFail run
// this resource only when a named one changed or failed, which is what lets a
// converge roll back or raise an alarm by itself.
//
// Creates, Unless and OnlyIf are guards, carried by every kind rather than only
// by `command`: expressing "only on the host holding the VIP" otherwise meant
// wrapping a perfectly good file or service in a shell command. Creates skips
// when the path exists, Unless when the command succeeds, OnlyIf runs only when
// it succeeds. A satisfied guard is an unchanged no-op, never a skip: skipped is
// reserved for a resource blocked by a failed requisite, and conflating the two
// would make the four-way count lie.
type Requisites struct {
	Require   []string `json:"require,omitempty"`
	Watch     []string `json:"watch,omitempty"`
	OnChanges []string `json:"on_changes,omitempty"`
	OnFail    []string `json:"on_fail,omitempty"`

	Creates string `json:"creates,omitempty"`
	Unless  string `json:"unless,omitempty"`
	OnlyIf  string `json:"only_if,omitempty"`
}

// File is a declarative file resource. Ensure selects what is managed: "file"
// (default) converges Content/Mode/ownership, "directory" makes a directory,
// "symlink" links Path at Content, "absent" removes Path; Recurse applies
// mode/ownership to a directory's contents too.
//
// Source ("konfig://<name>") pulls content from the org file store, and the
// controlplane sets SourceHash so the agent caches by sha256 and an unchanged
// converge transfers nothing. Render templates that content with the agent's
// facts before writing, done controlplane-side so the agent still receives
// plain Content. Validate runs a command against the candidate file with %s as
// the temporary path (`sshd -t -f %s`): a non-zero exit fails the resource and
// the destination is never touched, because the files with the highest blast
// radius are the ones a typo locks you out of, and an sshd_config written
// atomically is still written wrong.
type File struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Content    string `json:"content"`
	Source     string `json:"source,omitempty"`
	SourceHash string `json:"source_hash,omitempty"`
	Render     bool   `json:"render,omitempty"`

	Ensure   string `json:"ensure,omitempty"`
	Validate string `json:"validate,omitempty"`
	Mode     string `json:"mode,omitempty"`
	Owner    string `json:"owner,omitempty"`
	Group    string `json:"group,omitempty"`
	Recurse  bool   `json:"recurse,omitempty"`
	Requisites
}

// Package is a declarative package resource (Ensure: present | absent), using
// the host's package manager.
//
// Version pins the package, spelled the way that manager spells it rather than
// in a version grammar of konfig's own. Empty means any version: the host
// installs whatever its mirror offers and a later converge never notices it
// moved, whereas a pin is checked every converge, so an out-of-band upgrade is
// drift. A declared "1.24.0" is satisfied by an installed "1.24.0-1~deb12u1",
// since the release suffix is the packager's and not the declaration's.
type Package struct {
	Name    string `json:"name"`
	Ensure  string `json:"ensure"`
	Version string `json:"version,omitempty"`
	Requisites
}

// Service is a declarative service resource (Ensure: running | stopped), using
// the host's service manager.
//
// Enabled is boot persistence, declared and converged separately from whether
// the service runs right now; unset derives it from Ensure. Enablement used to
// be a side effect of starting, applied once and never re-checked, so
// `systemctl disable nginx` left the service running and the next converge
// reported unchanged while the host had quietly stopped being reproducible.
// Declared explicitly it also covers what the side effect could not express:
// enabled but not started, and running but deliberately not persisted.
type Service struct {
	Name    string `json:"name"`
	Ensure  string `json:"ensure"`
	Enabled *bool  `json:"enabled,omitempty"`
	Requisites
}

// BootPersistent reports whether this service should start at boot, and whether
// the declaration actually asked for it. An unset `enabled` on a `running`
// service is an implication rather than a request: it is converged, but a unit
// that cannot be enabled at all is not worth failing the resource over.
func (s Service) BootPersistent() (want bool, declared bool) {
	if s.Enabled != nil {
		return *s.Enabled, true
	}
	return s.Ensure != "stopped", false
}

// Id returns the resource identifier used in requisite references.
func (f File) Id() string { return "file." + f.Name }

// Id returns the resource identifier used in requisite references.
func (p Package) Id() string { return "package." + p.Name }

// Id returns the resource identifier used in requisite references.
func (s Service) Id() string { return "service." + s.Name }

// Command is a declarative command resource: the escape hatch for actions no
// other resource covers. Run is the command and the guards make it idempotent;
// without a guard it runs on every converge.
// The guards live on the embedded Requisites like every other kind's. Command
// used to re-declare Creates, Unless and OnlyIf at depth zero with the same JSON
// tags, which shadowed them - and since Reqs() returns the embedded struct, the
// runner's guard set was empty for the one kind guards were invented for. The
// verdict stayed correct only because applyCommandResource carried a duplicate
// copy of the logic, so deleting that "redundant" block would have silently
// un-guarded every command in the fleet with the tests still green.
type Command struct {
	Name string `json:"name"`
	Run  string `json:"run"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (c Command) Id() string { return "command." + c.Name }

// UserAccount is a declarative user account resource (Ensure: present |
// absent), managed with the host's useradd/usermod/userdel tools. Named
// UserAccount to avoid colliding with the auth User; its config vocabulary is
// still "user".
type UserAccount struct {
	Name           string   `json:"name"`
	Ensure         string   `json:"ensure"`
	UID            string   `json:"uid,omitempty"`
	GID            string   `json:"gid,omitempty"`
	Shell          string   `json:"shell,omitempty"`
	Home           string   `json:"home,omitempty"`
	AuthorizedKeys []string `json:"authorized_keys,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (u UserAccount) Id() string { return "user." + u.Name }

// Group is a declarative group resource (Ensure: present | absent), managed
// with groupadd/groupdel.
type Group struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"`
	GID    string `json:"gid,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (g Group) Id() string { return "group." + g.Name }

// Cron is a managed crontab entry keyed by Name (Ensure: present | absent,
// Schedule: "* * * * *"). konfig owns the line and tags it with a marker
// comment so it can be updated or removed idempotently.
type Cron struct {
	Name     string `json:"name"`
	Ensure   string `json:"ensure"`
	Command  string `json:"command"`
	Schedule string `json:"schedule"`
	User     string `json:"user,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (c Cron) Id() string { return "cron." + c.Name }

// Git clones a repository to Path and checks out Revision (a branch, tag or
// sha; default remote HEAD), keeping the working tree there on later converges.
//
// ForceReset discards local modifications before checking out. It is off by
// default because it destroys work, but without it a single edit in a deploy
// checkout fails the checkout on every converge forever, which is the failure
// it exists for.
type Git struct {
	Name       string `json:"name"`
	Repository string `json:"repository"`
	Path       string `json:"path"`
	Revision   string `json:"revision,omitempty"`
	ForceReset bool   `json:"force_reset,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (g Git) Id() string { return "git." + g.Name }

// Archive fetches a tarball from Source (an http(s) URL), verifies it against
// Sha256, and extracts it into Path. It is skipped when Creates already exists.
type Archive struct {
	Name    string `json:"name"`
	Source  string `json:"source"`
	Path    string `json:"path"`
	Sha256  string `json:"sha256,omitempty"`
	Creates string `json:"creates,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (a Archive) Id() string { return "archive." + a.Name }

// Sysctl sets a kernel parameter (Name, e.g. net.ipv4.ip_forward) to Value.
// Persist also renders a drop-in under /etc/sysctl.d so the value survives a
// reboot; it is opt-in because setting the running value alone is what the
// resource has always meant, and a document that says nothing keeps meaning it.
type Sysctl struct {
	Name    string `json:"name"`
	Value   string `json:"value"`
	Persist bool   `json:"persist,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (s Sysctl) Id() string { return "sysctl." + s.Name }

// Mount ensures a filesystem is mounted at Name, the mount point (Ensure:
// mounted | unmounted). Persist also converges the /etc/fstab entry so the
// mount survives a reboot, and an unmounted one stays gone across one; it is
// opt-in because mounting at runtime alone is what the resource has always
// meant.
type Mount struct {
	Name    string `json:"name"`
	Device  string `json:"device"`
	FsType  string `json:"fs_type,omitempty"`
	Options string `json:"options,omitempty"`
	Ensure  string `json:"ensure"`
	Persist bool   `json:"persist,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (m Mount) Id() string { return "mount." + m.Name }

// KernelModule ensures a kernel module is loaded or unloaded (Ensure: present |
// absent).
type KernelModule struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (k KernelModule) Id() string { return "kernel_module." + k.Name }

// LineInFile ensures a single line is present or absent in the file at Path
// (Ensure: present | absent).
//
// Regexp selects which existing line the resource owns, so a directive is
// replaced in place instead of a second one being appended: `PermitRootLogin
// no` declared against a file holding `PermitRootLogin yes` must overwrite it,
// because sshd honours the first occurrence and appending leaves the host at
// the opposite of the declaration. Without Regexp the match is literal.
// After/Before are patterns too, anchoring where a line is inserted when
// nothing matched.
type LineInFile struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Line   string `json:"line"`
	Regexp string `json:"regexp,omitempty"`
	After  string `json:"after,omitempty"`
	Before string `json:"before,omitempty"`
	Ensure string `json:"ensure"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (l LineInFile) Id() string { return "line_in_file." + l.Name }

// BlockInFile manages a marked block of text within the file at Path (Ensure:
// present | absent). The block is delimited by marker comments, defaulting to
// the resource name, so it can be updated or removed in place.
type BlockInFile struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Block  string `json:"block"`
	Marker string `json:"marker,omitempty"`
	Ensure string `json:"ensure"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (b BlockInFile) Id() string { return "block_in_file." + b.Name }

// PkgRepo is a third-party package repository (Ensure: present | absent): the
// source a `package` installs from when the host's own mirrors do not carry it.
// It replaces the four resources a repository used to need - a source list, a
// signing key, an index refresh, and ordering to sequence them - each shaped
// differently on every distro.
//
// Fields split by meaning rather than by which manager reads them: a location
// (URI, plus the apt-only Suites/Components/Architectures), an identity (Key or
// KeyURL), and a policy (Enabled, GPGCheck, Refresh, all unset-means-true). The
// agent renders whichever its host's manager understands and ignores the rest,
// so one declaration converges on Debian and on Fedora.
//
// Key is inline and ASCII-armoured so it is committed, reviewed in the pull
// request that adds the repository, and converged byte-for-byte, rather than
// being whatever a `curl | apt-key add` fetched the day each host was built.
// KeyURL is the weaker fallback for a key too unwieldy to commit, since what
// lands depends on the fetch.
type PkgRepo struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"`

	URI         string `json:"uri,omitempty"`
	Description string `json:"description,omitempty"`

	Suites        []string `json:"suites,omitempty"`
	Components    []string `json:"components,omitempty"`
	Architectures []string `json:"architectures,omitempty"`

	Key    string `json:"key,omitempty"`
	KeyURL string `json:"key_url,omitempty"`

	GPGCheck *bool `json:"gpg_check,omitempty"`
	Enabled  *bool `json:"enabled,omitempty"`
	Refresh  *bool `json:"refresh,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (p PkgRepo) Id() string { return "pkgrepo." + p.Name }

// Checked reports whether package signatures are verified. Unset is true: an
// unverified repository has to be asked for.
func (p PkgRepo) Checked() bool { return p.GPGCheck == nil || *p.GPGCheck }

// Active reports whether the repository is used as well as configured.
func (p PkgRepo) Active() bool { return p.Enabled == nil || *p.Enabled }

// Refreshes reports whether a change should be followed by an index update.
func (p PkgRepo) Refreshes() bool { return p.Refresh == nil || *p.Refresh }

// Label is the human description an rpm repo carries, defaulting to the name.
func (p PkgRepo) Label() string {
	if p.Description != "" {
		return p.Description
	}
	return p.Name
}

// SystemdUnit manages a systemd unit file (Ensure: present | absent): the
// content, the daemon-reload that makes systemd see it, and the enablement and
// run state that follow. Name is "myapp.service" or "backup.timer"; a bare name
// means .service, and timers come for free since a `.timer` is a unit like any
// other. It exists because konfig deliberately does not model containers, on
// the grounds that first-class unit authoring covers them - which only holds if
// authoring a unit really is first-class, and before this it was a file plus a
// daemon-reload command plus a service, ordered by hand every time.
//
// Empty Content declares a unit konfig does not write - the host's own or a
// package's - when the document wants only the state below. Path defaults to
// /etc/systemd/system/<name>, where an operator-authored unit belongs.  Enabled
// (boot persistence) and State (started | stopped) are converged and reported
// separately for the same reason `service` splits them, and unset leaves that
// half alone: what a `.timer` driving a oneshot `.service` needs. DaemonReload
// is unset-means-true, because a changed unit systemd has not re-read is the
// exact drift konfig exists to close.
type SystemdUnit struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"`

	Content string `json:"content,omitempty"`
	Path    string `json:"path,omitempty"`

	Enabled *bool  `json:"enabled,omitempty"`
	State   string `json:"state,omitempty"`

	DaemonReload *bool `json:"daemon_reload,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (u SystemdUnit) Id() string { return "systemd_unit." + u.Name }

// BootPersistent reports what the document asked of boot persistence, and
// whether it asked at all.
//
// The second return is the whole point, and its absence was a bug: the applier
// derived want from `Enabled != nil && *Enabled`, so an undeclared `enabled`
// became a positive request for *disabled*, and any unit the host already had
// enabled - sshd, docker, a vendor timer - was disabled by a document that only
// meant to manage its content. That is the opposite of what the type comment
// above promises, and the opposite of what `service` does through its own
// BootPersistent.
//
// Unlike Service, an unset `enabled` here implies nothing: a `systemd_unit`
// exists to converge halves independently, so silence about boot persistence
// means "leave it alone" rather than "infer it from State".
func (u SystemdUnit) BootPersistent() (want bool, declared bool) {
	if u.Enabled != nil {
		return *u.Enabled, true
	}
	return false, false
}

// UnitName is the unit's name as systemd spells it: a name with no type suffix
// is a service, which is the suffix an operator omits most often.
func (u SystemdUnit) UnitName() string {
	for _, suffix := range []string{
		".service", ".timer", ".socket", ".target", ".mount", ".path",
		".slice", ".scope", ".automount", ".swap", ".device",
	} {
		if strings.HasSuffix(u.Name, suffix) {
			return u.Name
		}
	}
	return u.Name + ".service"
}

// UnitPath is where the unit file is written: the declared path, or
// /etc/systemd/system/<unit>, the directory an operator's own units belong in.
func (u SystemdUnit) UnitPath() string {
	if u.Path != "" {
		return u.Path
	}
	return "/etc/systemd/system/" + u.UnitName()
}

// Reloads reports whether a content change should be followed by a
// daemon-reload. Unset is true.
func (u SystemdUnit) Reloads() bool { return u.DaemonReload == nil || *u.DaemonReload }

// Beacon is an agent-side watcher configured through the desired-state channel.
// The agent polls it every Interval seconds (default 10) and emits a beacon
// event on a state transition. Type is file (watching Path), service (Service)
// or disk (MountPoint, firing at Threshold percent used). Beacons are not
// converged like resources: they configure what the agent watches.
type Beacon struct {
	Name       string `json:"name"`
	Type       string `json:"type"`
	Path       string `json:"path,omitempty"`
	Service    string `json:"service,omitempty"`
	MountPoint string `json:"mount_point,omitempty"`
	Threshold  int    `json:"threshold,omitempty"`
	Interval   int    `json:"interval,omitempty"`
}

// DesiredState is the full set of resources an agent should converge to.
type DesiredState struct {
	Files         []File         `json:"files"`
	Packages      []Package      `json:"packages"`
	Services      []Service      `json:"services"`
	Commands      []Command      `json:"commands"`
	Users         []UserAccount  `json:"users"`
	Groups        []Group        `json:"groups"`
	Crons         []Cron         `json:"crons"`
	Gits          []Git          `json:"gits"`
	Archives      []Archive      `json:"archives"`
	Sysctls       []Sysctl       `json:"sysctls"`
	Mounts        []Mount        `json:"mounts"`
	KernelModules []KernelModule `json:"kernel_modules"`
	Lines         []LineInFile   `json:"lines"`
	Blocks        []BlockInFile  `json:"blocks"`
	PkgRepos      []PkgRepo      `json:"pkgrepos,omitempty"`
	SystemdUnits  []SystemdUnit  `json:"systemd_units,omitempty"`
	Beacons       []Beacon       `json:"beacons,omitempty"`
}

// ResourceSource attributes a merged resource to the layer that produced it, so
// the UI can link back to what is responsible. Origin is "manual" (a per-agent
// apply), "profile" (a matching profile's own document), or "module" (a module
// a matching profile includes); the profile/module fields are set accordingly.
type ResourceSource struct {
	Origin      string `json:"origin"`
	ProfileId   string `json:"profile_id,omitempty"`
	ProfileName string `json:"profile_name,omitempty"`
	ModuleId    string `json:"module_id,omitempty"`
	ModuleName  string `json:"module_name,omitempty"`
}

// ResourceIds returns the id ("<type>.<name>") of every resource in the state,
// in the registry's stable per-kind order. Used to attribute each merged
// resource to the layer that contributed it.
func (d DesiredState) ResourceIds() []string {
	ids := []string{}
	for _, resource := range d.Resources() {
		ids = append(ids, resource.Id())
	}
	return ids
}

// IsEmpty reports whether the desired state holds no resources. Beacons count:
// a state that only watches is still a state the agent must be sent.
func (d DesiredState) IsEmpty() bool {
	for _, kind := range Kinds {
		if kind.Len(&d) > 0 {
			return false
		}
	}
	return len(d.Beacons) == 0
}
