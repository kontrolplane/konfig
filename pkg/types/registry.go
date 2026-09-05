package types

// The resource-kind registry.
//
// Adding a kind used to mean editing eight mechanically identical call sites -
// the id list, the emptiness check, the merge, the partial-converge diff in
// both directions, the plan diff, the reference scanner - each a hand-written
// switch over every kind that could be forgotten in silence. A kind missing
// from Merge vanished when two profiles both matched; one missing from the
// partial diff was never re-dispatched after a config change. Neither failed
// anything: they under-reported. A kind now registers once here and each of
// those call sites became a loop over Kinds, while what genuinely differs per
// kind - the HCL block, the agent's applier, the validation rules - stays where
// it belongs and is named by a compiler error when it is missing.
//
// Beacons are deliberately not registered: they are agent-side watchers the
// agent replaces wholesale, they carry no requisites and take no part in the
// requisite graph, and they have no Id(). Registering them would mean every
// consumer of Kinds re-learning to exclude them.

// Resource is what every registered resource kind satisfies. Both methods come
// for free: Id() is declared per kind, and Reqs() is promoted from the embedded
// Requisites, so a new kind that embeds Requisites and declares an Id is already
// a Resource.
type Resource interface {
	Id() string
	Reqs() Requisites
}

// Reqs returns the requisites themselves, which is what promotes Requisites into
// the Resource interface for every kind that embeds it.
func (r Requisites) Reqs() Requisites { return r }

// Kind is one resource kind, reduced to the operations the kind-agnostic code
// needs. The closures are built from a typed registration, so the assertion
// back to the concrete type happens once, here, rather than at every call site.
//
// Name is the block type a document declares and the prefix of a requisite id
// ("file", "kernel_module"). Len counts them; List returns them boxed for the
// consumers that only read Id/Reqs; Filter writes those whose id passes keep
// into dst, leaving the kind nil when none do; Merge flattens the kind across
// states into dst, keeping the last value for each merge key and preserving
// first-seen order, so a later state wins.
type Kind struct {
	Name   string
	Len    func(*DesiredState) int
	List   func(*DesiredState) []Resource
	Filter func(src, dst *DesiredState, keep func(id string) bool)
	Merge  func(states []DesiredState, dst *DesiredState)
}

// Kinds is every registered resource kind, in the order a state reports them.
// The order is stable and is what ResourceIds walks, so a change here changes
// the order the console attributes resources to layers in.
var Kinds []Kind

// register wires one kind into the registry. field returns a pointer to the
// kind's slice on a state, which is what lets the same registration read, filter
// and write; key is the field a merge dedupes on (a file by its path, so two
// profiles declaring the same path collide as an operator expects, everything
// else by name).
func register[T Resource](name string, field func(*DesiredState) *[]T, key func(T) string) {

	Kinds = append(Kinds, Kind{
		Name: name,

		Len: func(state *DesiredState) int { return len(*field(state)) },

		List: func(state *DesiredState) []Resource {
			items := *field(state)
			out := make([]Resource, len(items))
			for i := range items {
				out[i] = items[i]
			}
			return out
		},

		Filter: func(src, dst *DesiredState, keep func(string) bool) {
			var out []T
			for _, item := range *field(src) {
				if keep(item.Id()) {
					out = append(out, item)
				}
			}
			*field(dst) = out
		},

		Merge: func(states []DesiredState, dst *DesiredState) {
			byKey := map[string]T{}
			order := []string{}
			for i := range states {
				for _, item := range *field(&states[i]) {
					k := key(item)
					if _, seen := byKey[k]; !seen {
						order = append(order, k)
					}
					byKey[k] = item
				}
			}
			if len(order) == 0 {
				return
			}
			merged := make([]T, 0, len(order))
			for _, k := range order {
				merged = append(merged, byKey[k])
			}
			*field(dst) = merged
		},
	})
}

// The registrations: the answer to "what resource kinds are there", in the
// order a state reports them.
func init() {
	register("file", func(s *DesiredState) *[]File { return &s.Files }, func(f File) string { return f.Path })
	register("package", func(s *DesiredState) *[]Package { return &s.Packages }, func(p Package) string { return p.Name })
	register("service", func(s *DesiredState) *[]Service { return &s.Services }, func(v Service) string { return v.Name })
	register("command", func(s *DesiredState) *[]Command { return &s.Commands }, func(c Command) string { return c.Name })
	register("user", func(s *DesiredState) *[]UserAccount { return &s.Users }, func(u UserAccount) string { return u.Name })
	register("group", func(s *DesiredState) *[]Group { return &s.Groups }, func(g Group) string { return g.Name })
	register("cron", func(s *DesiredState) *[]Cron { return &s.Crons }, func(c Cron) string { return c.Name })
	register("git", func(s *DesiredState) *[]Git { return &s.Gits }, func(g Git) string { return g.Name })
	register("archive", func(s *DesiredState) *[]Archive { return &s.Archives }, func(a Archive) string { return a.Name })
	register("sysctl", func(s *DesiredState) *[]Sysctl { return &s.Sysctls }, func(x Sysctl) string { return x.Name })
	register("mount", func(s *DesiredState) *[]Mount { return &s.Mounts }, func(m Mount) string { return m.Name })
	register("kernel_module", func(s *DesiredState) *[]KernelModule { return &s.KernelModules }, func(k KernelModule) string { return k.Name })
	register("line_in_file", func(s *DesiredState) *[]LineInFile { return &s.Lines }, func(l LineInFile) string { return l.Name })
	register("block_in_file", func(s *DesiredState) *[]BlockInFile { return &s.Blocks }, func(b BlockInFile) string { return b.Name })
	register("pkgrepo", func(s *DesiredState) *[]PkgRepo { return &s.PkgRepos }, func(p PkgRepo) string { return p.Name })
	register("systemd_unit", func(s *DesiredState) *[]SystemdUnit { return &s.SystemdUnits }, func(u SystemdUnit) string { return u.UnitName() })
}

// KindNames returns every registered kind's block type, which is what the
// reference scanner accepts and what an error message lists.
func KindNames() []string {
	names := make([]string, 0, len(Kinds))
	for _, kind := range Kinds {
		names = append(names, kind.Name)
	}
	return names
}

// Resources returns every resource in the state, boxed, in registry order.
// Beacons are not included: they are not resources.
func (d *DesiredState) Resources() []Resource {
	out := []Resource{}
	for _, kind := range Kinds {
		out = append(out, kind.List(d)...)
	}
	return out
}
