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

// File is a declarative file resource: the agent converges the file at Path to
// the given Content, Mode, and (optionally) ownership.
type File struct {
	Name       string `json:"name" yaml:"-"`
	Path       string `json:"path" yaml:"path"`
	Content    string `json:"content" yaml:"content"`
	Mode       string `json:"mode,omitempty" yaml:"mode"`
	Owner      string `json:"owner,omitempty" yaml:"owner"`
	Group      string `json:"group,omitempty" yaml:"group"`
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

// DesiredState is the full set of resources an agent should converge to.
type DesiredState struct {
	Files    []File    `json:"files"`
	Packages []Package `json:"packages"`
	Services []Service `json:"services"`
}

// IsEmpty reports whether the desired state holds no resources.
func (d DesiredState) IsEmpty() bool {
	return len(d.Files) == 0 && len(d.Packages) == 0 && len(d.Services) == 0
}
