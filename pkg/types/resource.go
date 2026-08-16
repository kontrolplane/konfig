package types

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
type Sysctl struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	Requisites
}

// Id returns the resource identifier used in requisite references.
func (s Sysctl) Id() string { return "sysctl." + s.Name }

// Mount ensures a filesystem is mounted (or not) at Name (the mount point).
type Mount struct {
	Name    string `json:"name"` // mount point
	Device  string `json:"device"`
	FsType  string `json:"fs_type,omitempty"`
	Options string `json:"options,omitempty"`
	Ensure  string `json:"ensure"` // mounted | unmounted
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
// in a stable per-kind order. Used to attribute each merged resource to the
// layer (manual apply, profile, module) that contributed it.
func (d DesiredState) ResourceIds() []string {
	ids := []string{}
	for _, f := range d.Files {
		ids = append(ids, f.Id())
	}
	for _, p := range d.Packages {
		ids = append(ids, p.Id())
	}
	for _, s := range d.Services {
		ids = append(ids, s.Id())
	}
	for _, c := range d.Commands {
		ids = append(ids, c.Id())
	}
	for _, u := range d.Users {
		ids = append(ids, u.Id())
	}
	for _, g := range d.Groups {
		ids = append(ids, g.Id())
	}
	for _, c := range d.Crons {
		ids = append(ids, c.Id())
	}
	for _, g := range d.Gits {
		ids = append(ids, g.Id())
	}
	for _, a := range d.Archives {
		ids = append(ids, a.Id())
	}
	for _, s := range d.Sysctls {
		ids = append(ids, s.Id())
	}
	for _, m := range d.Mounts {
		ids = append(ids, m.Id())
	}
	for _, k := range d.KernelModules {
		ids = append(ids, k.Id())
	}
	for _, l := range d.Lines {
		ids = append(ids, l.Id())
	}
	for _, b := range d.Blocks {
		ids = append(ids, b.Id())
	}
	return ids
}

// IsEmpty reports whether the desired state holds no resources.
func (d DesiredState) IsEmpty() bool {
	return len(d.Files) == 0 && len(d.Packages) == 0 && len(d.Services) == 0 &&
		len(d.Commands) == 0 && len(d.Users) == 0 && len(d.Groups) == 0 &&
		len(d.Crons) == 0 && len(d.Gits) == 0 && len(d.Archives) == 0 &&
		len(d.Sysctls) == 0 && len(d.Mounts) == 0 && len(d.KernelModules) == 0 &&
		len(d.Lines) == 0 && len(d.Blocks) == 0 && len(d.Beacons) == 0
}
