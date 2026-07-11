package types

// Requisites are cross-resource dependencies, referencing other resources by
// their id ("<type>.<name>", e.g. "package.nginx"). Require orders this
// resource after the named ones (and skips it if they fail). Watch also orders,
// and additionally triggers a refresh — a service is restarted — when a watched
// resource changed. Onchanges runs this resource only when a named resource
// changed. Every resource kind embeds these.
type Requisites struct {
	Require   []string `json:"require,omitempty" yaml:"require"`
	Watch     []string `json:"watch,omitempty" yaml:"watch"`
	Onchanges []string `json:"onchanges,omitempty" yaml:"onchanges"`
}

// File is a declarative file resource. Ensure selects what the resource manages:
// "file" (default) converges Content/Mode/ownership; "directory" makes a
// directory; "symlink" makes a link at Path pointing at Content; "absent"
// removes Path. Recurse applies mode/ownership to a directory's contents too.
type File struct {
	Name    string `json:"name" yaml:"-"`
	Path    string `json:"path" yaml:"path"`
	Content string `json:"content" yaml:"content"`
	Source  string `json:"source,omitempty" yaml:"source"` // konfig://<name>: content pulled from the org file store
	// SourceHash is set by the controlplane when Source resolves to a static
	// artifact: the agent fetches the content by this sha256 and caches it, so an
	// unchanged converge transfers nothing. Empty when the content is inlined
	// (a templated source, rendered per-agent).
	SourceHash string `json:"source_hash,omitempty" yaml:"-"`
	Template   bool   `json:"template,omitempty" yaml:"template"` // render a sourced file server-side with the agent's Jinja context

	Ensure     string `json:"ensure,omitempty" yaml:"ensure"` // file | directory | symlink | absent
	Mode       string `json:"mode,omitempty" yaml:"mode"`
	Owner      string `json:"owner,omitempty" yaml:"owner"`
	Group      string `json:"group,omitempty" yaml:"group"`
	Recurse    bool   `json:"recurse,omitempty" yaml:"recurse"`
	Requisites `yaml:",inline"`
}

// Package is a declarative package resource: the agent ensures the package is
// present or absent using the host's package manager.
type Package struct {
	Name       string `json:"name" yaml:"-"`
	Ensure     string `json:"ensure" yaml:"ensure"` // present | absent
	Requisites `yaml:",inline"`
}

// Service is a declarative service resource: the agent ensures the service is
// running or stopped using the host's service manager.
type Service struct {
	Name       string `json:"name" yaml:"-"`
	Ensure     string `json:"ensure" yaml:"ensure"` // running | stopped
	Requisites `yaml:",inline"`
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
// guard command succeeds (exit 0); Onlyif runs it only when a guard command
// succeeds. Without a guard the command runs on every converge.
type Command struct {
	Name       string `json:"name" yaml:"-"`
	Run        string `json:"run" yaml:"run"`
	Creates    string `json:"creates,omitempty" yaml:"creates"`
	Unless     string `json:"unless,omitempty" yaml:"unless"`
	Onlyif     string `json:"onlyif,omitempty" yaml:"onlyif"`
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (c Command) Id() string { return "cmd." + c.Name }

// UserAccount is a declarative user account resource, managed with the host's
// useradd/usermod/userdel tools. (Named UserAccount to avoid colliding with the
// auth User; its config vocabulary is still "user".)
type UserAccount struct {
	Name           string   `json:"name" yaml:"-"`
	Ensure         string   `json:"ensure" yaml:"ensure"` // present | absent
	UID            string   `json:"uid,omitempty" yaml:"uid"`
	GID            string   `json:"gid,omitempty" yaml:"gid"`
	Shell          string   `json:"shell,omitempty" yaml:"shell"`
	Home           string   `json:"home,omitempty" yaml:"home"`
	AuthorizedKeys []string `json:"authorized_keys,omitempty" yaml:"authorized_keys"`
	Requisites     `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (u UserAccount) Id() string { return "user." + u.Name }

// Group is a declarative group resource, managed with groupadd/groupdel.
type Group struct {
	Name       string `json:"name" yaml:"-"`
	Ensure     string `json:"ensure" yaml:"ensure"` // present | absent
	GID        string `json:"gid,omitempty" yaml:"gid"`
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (g Group) Id() string { return "group." + g.Name }

// Cron is a managed crontab entry keyed by Name. konfig owns the line and tags
// it with a marker comment so it can be updated or removed idempotently.
type Cron struct {
	Name       string `json:"name" yaml:"-"`
	Ensure     string `json:"ensure" yaml:"ensure"` // present | absent
	Command    string `json:"command" yaml:"command"`
	Schedule   string `json:"schedule" yaml:"schedule"` // "* * * * *"
	User       string `json:"user,omitempty" yaml:"user"`
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (c Cron) Id() string { return "cron." + c.Name }

// Git clones a repository to Path and checks out Rev, keeping the working tree
// at that revision on subsequent converges.
type Git struct {
	Name       string `json:"name" yaml:"-"`
	Repo       string `json:"repo" yaml:"repo"`
	Path       string `json:"path" yaml:"path"`
	Rev        string `json:"rev,omitempty" yaml:"rev"` // branch, tag, or sha; default remote HEAD
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (g Git) Id() string { return "git." + g.Name }

// Archive fetches a tarball from Source, verifies it against Sha256, and
// extracts it into Path. It is skipped when Creates already exists.
type Archive struct {
	Name       string `json:"name" yaml:"-"`
	Source     string `json:"source" yaml:"source"` // http(s) URL
	Path       string `json:"path" yaml:"path"`     // extraction directory
	Sha256     string `json:"sha256,omitempty" yaml:"sha256"`
	Creates    string `json:"creates,omitempty" yaml:"creates"`
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (a Archive) Id() string { return "archive." + a.Name }

// Sysctl sets a kernel parameter (Name, e.g. net.ipv4.ip_forward) to Value.
type Sysctl struct {
	Name       string `json:"name" yaml:"-"`
	Value      string `json:"value" yaml:"value"`
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (s Sysctl) Id() string { return "sysctl." + s.Name }

// Mount ensures a filesystem is mounted (or not) at Name (the mount point).
type Mount struct {
	Name       string `json:"name" yaml:"-"` // mount point
	Device     string `json:"device" yaml:"device"`
	Fstype     string `json:"fstype,omitempty" yaml:"fstype"`
	Options    string `json:"options,omitempty" yaml:"options"`
	Ensure     string `json:"ensure" yaml:"ensure"` // mounted | unmounted
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (m Mount) Id() string { return "mount." + m.Name }

// KernelModule ensures a kernel module is loaded or unloaded.
type KernelModule struct {
	Name       string `json:"name" yaml:"-"`
	Ensure     string `json:"ensure" yaml:"ensure"` // present (loaded) | absent (unloaded)
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (k KernelModule) Id() string { return "kernel_module." + k.Name }

// LineInFile ensures a single line is present or absent in the file at Path.
type LineInFile struct {
	Name       string `json:"name" yaml:"-"`
	Path       string `json:"path" yaml:"path"`
	Line       string `json:"line" yaml:"line"`
	Ensure     string `json:"ensure" yaml:"ensure"` // present | absent
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (l LineInFile) Id() string { return "line_in_file." + l.Name }

// BlockInFile manages a marked block of text within the file at Path. The block
// is delimited by marker comments so it can be updated or removed in place.
type BlockInFile struct {
	Name       string `json:"name" yaml:"-"`
	Path       string `json:"path" yaml:"path"`
	Block      string `json:"block" yaml:"block"`
	Marker     string `json:"marker,omitempty" yaml:"marker"` // default the resource name
	Ensure     string `json:"ensure" yaml:"ensure"`           // present | absent
	Requisites `yaml:",inline"`
}

// Id returns the resource identifier used in requisite references.
func (b BlockInFile) Id() string { return "block_in_file." + b.Name }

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
}

// IsEmpty reports whether the desired state holds no resources.
func (d DesiredState) IsEmpty() bool {
	return len(d.Files) == 0 && len(d.Packages) == 0 && len(d.Services) == 0 &&
		len(d.Commands) == 0 && len(d.Users) == 0 && len(d.Groups) == 0 &&
		len(d.Crons) == 0 && len(d.Gits) == 0 && len(d.Archives) == 0 &&
		len(d.Sysctls) == 0 && len(d.Mounts) == 0 && len(d.KernelModules) == 0 &&
		len(d.Lines) == 0 && len(d.Blocks) == 0
}
