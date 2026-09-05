package types

import "strings"

// Requisites are cross-resource dependencies, referencing other resources by
// their id ("<type>.<name>", e.g. "package.nginx"). Require orders this
// resource after the named ones (and skips it if they fail). Watch also orders,
// and additionally triggers a refresh: a service is restarted: when a watched
// resource changed. OnChanges runs this resource only when a named resource
// changed. Every resource kind embeds these.
type Requisites struct {
	Require   []string `json:"require,omitempty"`
	Watch     []string `json:"watch,omitempty"`
	OnChanges []string `json:"on_changes,omitempty"`
	// OnFail is the mirror of OnChanges against the failed set rather than the
	// changed one: run this resource only when a named resource *failed*. It is
	// what lets a converge roll back or raise an alarm itself, instead of leaving
	// an operator to notice. Without it, a resource behind a failure can only be
	// skipped.
	OnFail []string `json:"on_fail,omitempty"`

	// Guards, on every resource rather than only on `command`.
	//
	// salt puts them everywhere for mundane reasons - "only on the host holding
	// the VIP", "not while this marker exists" - and konfig had them on one kind,
	// so expressing that meant wrapping a perfectly good `file` or `service` in a
	// shell command and losing everything the resource knew how to do. A
	// satisfied guard is an *unchanged* no-op, never a skip: skipped is reserved
	// for a resource blocked by a failed requisite, and conflating the two would
	// make the four-way count lie.
	//
	// Creates: skip when this path exists. Unless: skip when the command
	// succeeds. OnlyIf: run only when the command succeeds.
	Creates string `json:"creates,omitempty"`
	Unless  string `json:"unless,omitempty"`
	OnlyIf  string `json:"only_if,omitempty"`
}

// File is a declarative file resource. Ensure selects what the resource manages:
// "file" (default) converges Content/Mode/ownership; "directory" makes a
// directory; "symlink" makes a link at Path pointing at Content; "absent"
// removes Path. Recurse applies mode/ownership to a directory's contents too.
type File struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Content string `json:"content"`
	Source  string `json:"source,omitempty"` // konfig://<name>: content pulled from the org file store
	// SourceHash is set by the controlplane when Source resolves to a stored
	// artifact: the agent fetches the content by this sha256 and caches it, so an
	// unchanged converge transfers nothing.
	SourceHash string `json:"source_hash,omitempty"`
	// Render templates the sourced content with the agent's facts/value before
	// writing (Go text/template). The controlplane renders and inlines it, so the
	// agent still receives plain Content.
	Render bool `json:"render,omitempty"`

	Ensure string `json:"ensure,omitempty"` // file | directory | symlink | absent
	// Validate is a command run against the *candidate* file before it is moved
	// into place, with %s replaced by the temporary path: `sshd -t -f %s`. A
	// non-zero exit fails the resource and the destination is never touched.
	//
	// salt has check_cmd for the same reason konfig needs it: the files with the
	// highest blast radius are exactly the ones a typo locks you out of, and an
	// sshd_config or a sudoers written atomically is still written wrong. It
	// composes with the temp-file-then-rename the atomic write already does.
	Validate string `json:"validate,omitempty"`
	Mode     string `json:"mode,omitempty"`
	Owner    string `json:"owner,omitempty"`
	Group    string `json:"group,omitempty"`
	Recurse  bool   `json:"recurse,omitempty"`
	Requisites
}

// Package is a declarative package resource: the agent ensures the package is
// present or absent using the host's package manager.
type Package struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"` // present | absent
	// Version pins the package. Empty means "any version", which is what konfig
	// has always done: the host installs whatever its mirror offers today and a
	// later converge never notices it moved. A pinned package is checked on every
	// converge like any other resource, so an out-of-band upgrade is drift.
	//
	// The string is spelled the way the host's package manager spells it, for the
	// same reason a `service` label is the host's name for the unit: konfig passes
	// it to apt/apk/dnf rather than inventing a version grammar of its own.
	// A declared "1.24.0" is still counted as satisfied by an installed
	// "1.24.0-1~deb12u1", since the release suffix is the packager's, not the
	// declaration's.
	Version string `json:"version,omitempty"`
	Requisites
}

// Service is a declarative service resource: the agent ensures the service is
// running or stopped using the host's service manager.
type Service struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"` // running | stopped
	// Enabled is boot persistence, declared and converged separately from whether
	// the service is running right now. Unset derives it from Ensure: `running`
	// means the service is expected back after a reboot, `stopped` says nothing
	// about boot at all.
	//
	// It exists because enablement used to be a side effect of starting, applied
	// once and never checked again: `systemctl disable nginx` on a host left the
	// service running, so the next converge reported "unchanged" while the host
	// had quietly stopped being reproducible. Declared explicitly, it also covers
	// the two states the side effect could not express — enabled but not started
	// (a socket-activated unit, a reboot-deferred rollout), and running but
	// deliberately not persisted.
	Enabled *bool `json:"enabled,omitempty"`
	Requisites
}

// BootPersistent reports whether this service should start at boot, and whether
// that is something the declaration actually asked for. An unset `enabled` on a
// `running` service is an implication, not a request: it is converged, but a unit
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
// other resource covers. Run is the command; the guards make it idempotent.
// Creates skips the command when its path already exists; Unless skips it when a
// guard command succeeds (exit 0); OnlyIf runs it only when a guard command
// succeeds. Without a guard the command runs on every converge.
type Command struct {
	Name    string `json:"name"`
	Run     string `json:"run"`
	Creates string `json:"creates,omitempty"`
	Unless  string `json:"unless,omitempty"`
	OnlyIf  string `json:"only_if,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (c Command) Id() string { return "command." + c.Name }

// UserAccount is a declarative user account resource, managed with the host's
// useradd/usermod/userdel tools. (Named UserAccount to avoid colliding with the
// auth User; its config vocabulary is still "user".)
type UserAccount struct {
	Name           string   `json:"name"`
	Ensure         string   `json:"ensure"` // present | absent
	UID            string   `json:"uid,omitempty"`
	GID            string   `json:"gid,omitempty"`
	Shell          string   `json:"shell,omitempty"`
	Home           string   `json:"home,omitempty"`
	AuthorizedKeys []string `json:"authorized_keys,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (u UserAccount) Id() string { return "user." + u.Name }

// Group is a declarative group resource, managed with groupadd/groupdel.
type Group struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"` // present | absent
	GID    string `json:"gid,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (g Group) Id() string { return "group." + g.Name }

// Cron is a managed crontab entry keyed by Name. konfig owns the line and tags
// it with a marker comment so it can be updated or removed idempotently.
type Cron struct {
	Name     string `json:"name"`
	Ensure   string `json:"ensure"` // present | absent
	Command  string `json:"command"`
	Schedule string `json:"schedule"` // "* * * * *"
	User     string `json:"user,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (c Cron) Id() string { return "cron." + c.Name }

// Git clones a repository to Path and checks out Revision, keeping the working tree
// at that revision on subsequent converges.
type Git struct {
	Name       string `json:"name"`
	Repository string `json:"repository"`
	Path       string `json:"path"`
	Revision   string `json:"revision,omitempty"` // branch, tag, or sha; default remote HEAD
	// ForceReset discards local modifications (git reset --hard) before checking
	// out. Off by default because it destroys work: a single edit in a deploy
	// checkout otherwise fails the checkout on every converge forever, which is
	// the failure this exists for.
	ForceReset bool `json:"force_reset,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (g Git) Id() string { return "git." + g.Name }

// Archive fetches a tarball from Source, verifies it against Sha256, and
// extracts it into Path. It is skipped when Creates already exists.
type Archive struct {
	Name    string `json:"name"`
	Source  string `json:"source"` // http(s) URL
	Path    string `json:"path"`   // extraction directory
	Sha256  string `json:"sha256,omitempty"`
	Creates string `json:"creates,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (a Archive) Id() string { return "archive." + a.Name }

// Sysctl sets a kernel parameter (Name, e.g. net.ipv4.ip_forward) to Value.
//
// Persist additionally renders a drop-in under /etc/sysctl.d, so the value
// survives a reboot. It is opt-in: setting the running value alone is what the
// resource has always meant, and a document that says nothing keeps meaning it.
type Sysctl struct {
	Name    string `json:"name"`
	Value   string `json:"value"`
	Persist bool   `json:"persist,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (s Sysctl) Id() string { return "sysctl." + s.Name }

// Mount ensures a filesystem is mounted (or not) at Name (the mount point).
//
// Persist additionally converges the entry in /etc/fstab, so the mount survives
// a reboot (and an `unmounted` one stays gone across one). It is opt-in: mounting
// at runtime alone is what the resource has always meant.
type Mount struct {
	Name    string `json:"name"` // mount point
	Device  string `json:"device"`
	FsType  string `json:"fs_type,omitempty"`
	Options string `json:"options,omitempty"`
	Ensure  string `json:"ensure"` // mounted | unmounted
	Persist bool   `json:"persist,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (m Mount) Id() string { return "mount." + m.Name }

// KernelModule ensures a kernel module is loaded or unloaded.
type KernelModule struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"` // present (loaded) | absent (unloaded)
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (k KernelModule) Id() string { return "kernel_module." + k.Name }

// LineInFile ensures a single line is present or absent in the file at Path.
//
// Regexp selects which existing line the resource owns, so a directive is
// replaced in place instead of a second one being appended: `PermitRootLogin no`
// declared against a file holding `PermitRootLogin yes` must overwrite it,
// because sshd honours the first occurrence and appending leaves the host at the
// opposite of the declaration. Without Regexp the match is literal, which is what
// konfig has always done. After/Before anchor where a line is inserted when
// nothing matched (both are patterns too).
type LineInFile struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Line   string `json:"line"`
	Regexp string `json:"regexp,omitempty"`
	After  string `json:"after,omitempty"`
	Before string `json:"before,omitempty"`
	Ensure string `json:"ensure"` // present | absent
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (l LineInFile) Id() string { return "line_in_file." + l.Name }

// BlockInFile manages a marked block of text within the file at Path. The block
// is delimited by marker comments so it can be updated or removed in place.
type BlockInFile struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Block  string `json:"block"`
	Marker string `json:"marker,omitempty"` // default the resource name
	Ensure string `json:"ensure"`           // present | absent
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (b BlockInFile) Id() string { return "block_in_file." + b.Name }

// PkgRepo is a third-party package repository: the source a `package` resource
// installs from when the host's own mirrors do not carry it.
//
// It is the one resource kind the breadth review found genuinely missing. Every
// real config tree installs something from outside the distribution, and konfig's
// answer was four fiddly resources per repository - a `file` for the source list,
// a `file` or a `command` for the signing key, a `command` to refresh the index,
// and a `service` or ordering to make them happen in the right sequence - shaped
// differently on every distro. Absorbing that divergence is what a resource is
// for, which is why the four collapse into this one.
//
// The fields split by what they mean rather than by which manager reads them: a
// repository has a location (URI, and on apt the Suites/Components/Architectures
// that finish the coordinate), an identity (its signing Key), and a policy
// (Enabled, GPGCheck). The agent renders whichever of them its host's manager
// understands and ignores the rest, so one declaration converges on Debian and
// on Fedora without the document naming either.
type PkgRepo struct {
	Name   string `json:"name"`
	Ensure string `json:"ensure"` // present | absent

	// URI is the repository's base url.
	URI string `json:"uri,omitempty"`
	// Description is the human label an rpm repo carries as `name=`. Defaults to
	// the resource name, which is what the repo is called everywhere else.
	Description string `json:"description,omitempty"`

	// Suites and Components are apt's remaining coordinates ("bookworm",
	// "stable"), and Architectures restricts the repository to named ones so an
	// amd64-only third party does not break `apt-get update` on an arm64 host that
	// also has the repo. All three are ignored by rpm and apk hosts, which name a
	// repository by its url alone.
	Suites        []string `json:"suites,omitempty"`
	Components    []string `json:"components,omitempty"`
	Architectures []string `json:"architectures,omitempty"`

	// Key is the repository's signing key, ASCII-armoured, inline in the
	// document. Inline is the path konfig prefers and the reason this resource is
	// worth having: the key is then committed, reviewed in the pull request that
	// adds the repository, and converged byte-for-byte, rather than being whatever
	// a `curl | apt-key add` fetched on the day each host was built.
	Key string `json:"key,omitempty"`
	// KeyURL fetches the key instead, for a repository whose key is too unwieldy
	// to commit. It is a weaker guarantee - what lands depends on the fetch - so a
	// document that can inline the key should.
	KeyURL string `json:"key_url,omitempty"`

	// GPGCheck verifies package signatures against the key. Unset means true: a
	// repository konfig configured without signature checking is a supply chain an
	// operator did not know they had opted into, so turning it off is a decision
	// the document has to state.
	GPGCheck *bool `json:"gpg_check,omitempty"`
	// Enabled configures the repository without using it. Unset means true.
	Enabled *bool `json:"enabled,omitempty"`
	// Refresh runs the manager's index update after a change, so a `package` that
	// requires this repository can be installed in the same converge. Unset means
	// true; it is worth turning off only on a host where the update is slow and
	// something else already does it.
	Refresh *bool `json:"refresh,omitempty"`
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

// SystemdUnit manages a systemd unit file: the content, the daemon-reload that
// makes systemd see it, and the enablement and run state that follow from it.
//
// It is the kind the "no container resource" answer already implied. konfig
// deliberately does not model containers, on the grounds that first-class unit
// authoring covers them on any modern host - which is only true if authoring a
// unit is actually first-class, and before this it was a `file` into
// /etc/systemd/system plus a `command` running daemon-reload plus a `service`,
// with the ordering between them written out by hand in every document that
// needed one. It subsumes timers for free: a `.timer` is a unit like any other,
// so the name carries the suffix.
type SystemdUnit struct {
	Name   string `json:"name"`   // "myapp.service", "backup.timer"; a bare name means .service
	Ensure string `json:"ensure"` // present | absent

	// Content is the unit file. A unit with no content is one konfig does not
	// write - the host's own or a package's - which is still worth declaring when
	// what the document wants is the enablement and state below.
	Content string `json:"content,omitempty"`
	// Path overrides where the unit is written. The default is
	// /etc/systemd/system/<name>, which is where an operator-authored unit belongs:
	// /usr/lib is the package manager's.
	Path string `json:"path,omitempty"`

	// Enabled is boot persistence, and State is whether the unit runs right now,
	// both converged and reported separately for the same reason `service` splits
	// them. Unset leaves that half alone, which is what a `.timer` paired with a
	// oneshot `.service` needs: the service is enabled by nothing and started by
	// the timer.
	Enabled *bool  `json:"enabled,omitempty"`
	State   string `json:"state,omitempty"` // started | stopped; empty leaves it alone

	// DaemonReload runs `systemctl daemon-reload` after the file changes. Unset
	// means true, because a changed unit systemd has not re-read is a host whose
	// running configuration silently differs from its declared one - the exact
	// drift konfig exists to close.
	DaemonReload *bool `json:"daemon_reload,omitempty"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (u SystemdUnit) Id() string { return "systemd_unit." + u.Name }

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
// /etc/systemd/system/<unit>, which is the directory an operator's own units
// belong in.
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
// The agent polls it and emits a beacon event on a state transition: a file
// changed, a service went down, disk crossed a threshold. Beacons are not
// converged like resources: they configure what the agent watches.
type Beacon struct {
	Name       string `json:"name"`
	Type       string `json:"type"`                  // file | service | disk
	Path       string `json:"path,omitempty"`        // file: the watched path
	Service    string `json:"service,omitempty"`     // service: the watched service
	MountPoint string `json:"mount_point,omitempty"` // disk: the watched mountpoint
	Threshold  int    `json:"threshold,omitempty"`   // disk: percent-used that fires the beacon
	Interval   int    `json:"interval,omitempty"`    // seconds between polls (default 10)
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
// in a stable per-kind order (the registry's). Used to attribute each merged
// resource to the layer (manual apply, profile, module) that contributed it.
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
