package types

import (
	"testing"
)

// The unset-means-true fields.
//
// Four of these decide something an operator would rather not have decided for
// them: whether package signatures are verified, whether a repository is used,
// whether a changed unit is re-read by systemd, whether a service persists
// across a boot. Each is a *bool so that "not declared" and "declared false"
// stay apart on the wire, and each has a helper here that resolves the three
// states into the two the agent acts on.
//
// The helpers are one-liners, which is exactly why they are worth pinning: they
// are the kind of expression that gets "simplified" to `*p` or inverted in a
// refactor, and every one of those mistakes converges the opposite of the
// default and reports success. GPGCheck is the sharpest - unset resolving to
// false is a repository installing unsigned packages, on every host that
// declared nothing at all.
func TestUnsetTriStatesResolveToTheSafeDefault(t *testing.T) {

	no, yes := false, true

	cases := []struct {
		name string
		got  bool
		want bool
	}{
		{"pkgrepo signatures are checked unless waived", PkgRepo{}.Checked(), true},
		{"pkgrepo gpg_check = false is honoured", PkgRepo{GPGCheck: &no}.Checked(), false},
		{"pkgrepo gpg_check = true is honoured", PkgRepo{GPGCheck: &yes}.Checked(), true},

		{"pkgrepo is active unless disabled", PkgRepo{}.Active(), true},
		{"pkgrepo enabled = false is honoured", PkgRepo{Enabled: &no}.Active(), false},

		{"pkgrepo refreshes unless told not to", PkgRepo{}.Refreshes(), true},
		{"pkgrepo refresh = false is honoured", PkgRepo{Refresh: &no}.Refreshes(), false},

		{"a unit is daemon-reloaded unless told not to", SystemdUnit{}.Reloads(), true},
		{"unit daemon_reload = false is honoured", SystemdUnit{DaemonReload: &no}.Reloads(), false},
	}

	for _, testCase := range cases {
		if testCase.got != testCase.want {
			t.Errorf("%s: got %v, want %v", testCase.name, testCase.got, testCase.want)
		}
	}
}

// BootPersistent answers two questions at once, and the second one is the point:
// an unset `enabled` on a running service is an implication konfig converges but
// will not fail the resource over, while a declared one is a request it will.
// Collapsing the pair into a single bool would make a unit that cannot be
// enabled at all - a static unit, a generated one - fail a converge that never
// asked for enablement.
func TestServiceBootPersistence(t *testing.T) {

	no, yes := false, true

	cases := []struct {
		name     string
		service  Service
		want     bool
		declared bool
	}{
		{"running with no opinion is implied persistent", Service{Ensure: "running"}, true, false},
		{"stopped with no opinion is implied not persistent", Service{Ensure: "stopped"}, false, false},
		{
			// the case the field exists for: run it now, do not bring it back at
			// boot. an implication cannot express this, and a bare bool would
			// serialise it identically to saying nothing.
			"running with enabled = false is a declared no",
			Service{Ensure: "running", Enabled: &no}, false, true,
		},
		{
			// and its mirror: enabled but deliberately not started, which is what
			// a unit driven by a timer or a socket wants.
			"stopped with enabled = true is a declared yes",
			Service{Ensure: "stopped", Enabled: &yes}, true, true,
		},
		{
			// an empty ensure is not "stopped": a service resource that declares
			// nothing still defaults to running, so treating the zero value as
			// stopped would disable services on a document that never said so.
			"an unspecified ensure is not stopped",
			Service{}, true, false,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			want, declared := testCase.service.BootPersistent()
			if want != testCase.want || declared != testCase.declared {
				t.Errorf("BootPersistent() = (%v, %v), want (%v, %v)",
					want, declared, testCase.want, testCase.declared)
			}
		})
	}
}

// A unit name with no type suffix is a service, which is the suffix an operator
// omits most often. The list of suffixes is the interesting part: a name ending
// in one of them is already a unit name, and appending `.service` to `foo.timer`
// would write the file to the wrong path and daemon-reload something that does
// not exist.
func TestSystemdUnitNaming(t *testing.T) {

	cases := []struct {
		name     string
		unit     SystemdUnit
		wantName string
		wantPath string
	}{
		{
			"a bare name is a service",
			SystemdUnit{Name: "myapp"},
			"myapp.service", "/etc/systemd/system/myapp.service",
		},
		{
			"an explicit .service is left alone",
			SystemdUnit{Name: "myapp.service"},
			"myapp.service", "/etc/systemd/system/myapp.service",
		},
		{
			// timers come for free only because a .timer is recognised as a unit
			// name; this is the case that makes konfig's "no container model"
			// argument hold.
			"a timer keeps its suffix",
			SystemdUnit{Name: "backup.timer"},
			"backup.timer", "/etc/systemd/system/backup.timer",
		},
		{
			"a socket keeps its suffix",
			SystemdUnit{Name: "app.socket"},
			"app.socket", "/etc/systemd/system/app.socket",
		},
		{
			// a mount unit's name is a path-derived name that already carries a
			// suffix konfig also uses as a resource kind, which is why the suffix
			// list is matched rather than guessed at.
			"a mount unit keeps its suffix",
			SystemdUnit{Name: "srv-data.mount"},
			"srv-data.mount", "/etc/systemd/system/srv-data.mount",
		},
		{
			// a dot in the middle is not a suffix: a reverse-DNS unit name is
			// ordinary, and truncating or accepting it as-is would both be wrong.
			"a dotted name that is not a unit type is still a service",
			SystemdUnit{Name: "com.example.agent"},
			"com.example.agent.service", "/etc/systemd/system/com.example.agent.service",
		},
		{
			// a declared path wins, and it is not re-derived from the name: this
			// is how a drop-in or a vendor directory is targeted.
			"a declared path wins",
			SystemdUnit{Name: "myapp", Path: "/usr/lib/systemd/system/myapp.service"},
			"myapp.service", "/usr/lib/systemd/system/myapp.service",
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := testCase.unit.UnitName(); got != testCase.wantName {
				t.Errorf("UnitName() = %q, want %q", got, testCase.wantName)
			}
			if got := testCase.unit.UnitPath(); got != testCase.wantPath {
				t.Errorf("UnitPath() = %q, want %q", got, testCase.wantPath)
			}
		})
	}
}

// systemd_unit is the one kind that does not merge by its declared name: two
// documents writing `myapp` and `myapp.service` are the same unit at the same
// path, and merging them as two resources would have them overwrite each other
// on every converge with nothing reporting the fight. The registry takes
// UnitName() for exactly that reason, which is a detail a copy-pasted
// registration would lose.
func TestSystemdUnitsMergeByUnitNameNotDeclaredName(t *testing.T) {

	base := DesiredState{SystemdUnits: []SystemdUnit{{Name: "myapp", Ensure: "present", Content: "base"}}}
	over := DesiredState{SystemdUnits: []SystemdUnit{{Name: "myapp.service", Ensure: "present", Content: "override"}}}

	merged := DesiredState{}
	for _, kind := range Kinds {
		kind.Merge([]DesiredState{base, over}, &merged)
	}

	if len(merged.SystemdUnits) != 1 {
		t.Fatalf("`myapp` and `myapp.service` merged to %d units, want 1: they are one unit "+
			"at one path, and two of them would fight every converge", len(merged.SystemdUnits))
	}
	if merged.SystemdUnits[0].Content != "override" {
		t.Errorf("the later document lost the merge: content is %q", merged.SystemdUnits[0].Content)
	}
}

// A repository's rpm description defaults to its name rather than to empty: the
// description is what a host's repo file shows, and an empty one is a repository
// nobody can identify from the machine.
func TestPkgRepoLabel(t *testing.T) {

	if got := (PkgRepo{Name: "internal"}).Label(); got != "internal" {
		t.Errorf("an undescribed repo labels as %q, want its name", got)
	}
	if got := (PkgRepo{Name: "internal", Description: "Internal mirror"}).Label(); got != "Internal mirror" {
		t.Errorf("a described repo labels as %q, want the description", got)
	}
}

// A module parameter's default is a pointer so that "no default, an include must
// supply this" stays distinguishable from "defaults to the empty string" - an
// optional flag that renders to nothing being a real thing to declare. Both
// resolve to "" at render time, and only the authoring tools care which is
// which, so the two methods have to disagree in exactly one case.
func TestModuleParameterDefaults(t *testing.T) {

	empty := ""
	value := "nginx"

	cases := []struct {
		name      string
		parameter ModuleParameter
		wantValue string
		required  bool
	}{
		{"no default declared", ModuleParameter{Name: "listen"}, "", true},
		{"an explicit empty default", ModuleParameter{Name: "listen", Default: &empty}, "", false},
		{"a declared default", ModuleParameter{Name: "listen", Default: &value}, "nginx", false},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := testCase.parameter.Value(); got != testCase.wantValue {
				t.Errorf("Value() = %q, want %q", got, testCase.wantValue)
			}
			if got := testCase.parameter.Required(); got != testCase.required {
				t.Errorf("Required() = %v, want %v", got, testCase.required)
			}
		})
	}
}

// A step's health gate is present only when it names something to wait for. An
// empty `for` on a declared wait block is the case worth pinning: it is what a
// half-written document produces, and treating it as a gate would hold every
// wave on a condition nothing can satisfy until the timeout fails the step.
func TestStepGate(t *testing.T) {

	cases := []struct {
		name  string
		step  Step
		gated bool
		waits string
	}{
		{"no wait block", Step{Name: "restart"}, false, ""},
		{"a wait block with no condition", Step{Wait: &Wait{}}, false, ""},
		{"waiting for online", Step{Wait: &Wait{For: WaitForOnline}}, true, WaitForOnline},
		{"waiting for converged", Step{Wait: &Wait{For: WaitForConverged, Timeout: "15m"}}, true, WaitForConverged},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			gate, gated := testCase.step.Gate()
			if gated != testCase.gated {
				t.Fatalf("Gate() reported gated=%v, want %v", gated, testCase.gated)
			}
			if gate.For != testCase.waits {
				t.Errorf("Gate() waits for %q, want %q", gate.For, testCase.waits)
			}
		})
	}
}

// The four verdict counts are stored rather than derived, so that a reader
// wanting only the headline does not walk the results and a truncated view still
// reports the run's real shape. That only works while the counts and the results
// agree, and Total is the arithmetic the summary line is checked with.
func TestStateReportTotals(t *testing.T) {

	report := StateReport{
		Results: []ResourceResult{
			{Id: "file.motd", Verdict: VerdictChanged},
			{Id: "package.curl", Verdict: VerdictUnchanged},
			{Id: "service.nginx", Verdict: VerdictSkipped},
			{Id: "command.migrate", Verdict: VerdictFailed},
		},
		Changed: 1, Unchanged: 1, Skipped: 1, Failed: 1,
	}

	if got := report.Total(); got != len(report.Results) {
		t.Errorf("Total() = %d, want %d: the counts must add up to the rows under them",
			got, len(report.Results))
	}
	if !report.AnyFailed() {
		t.Error("a run with a failed resource does not report a failure")
	}

	// an empty run is a real outcome - an agent whose desired state is empty -
	// and it is not a failure.
	empty := StateReport{}
	if empty.Total() != 0 || empty.AnyFailed() {
		t.Errorf("an empty report totals %d, failed=%v", empty.Total(), empty.AnyFailed())
	}

	// a partial converge that changed nothing but failed something must not read
	// as clean just because nothing changed.
	if !(StateReport{Failed: 1}).AnyFailed() {
		t.Error("a report with a failure and no changes does not report a failure")
	}
}

// Role checks are an authorisation decision, so the closed set matters more than
// the two true cases: an unrecognised role - a typo in a seeded row, a role from
// a newer build - must not manage the organisation.
func TestIsOrgManager(t *testing.T) {

	cases := map[string]bool{
		RoleOwner:   true,
		RoleAdmin:   true,
		RoleMember:  false,
		"":          false,
		"Owner":     false,
		"owner ":    false,
		"superuser": false,
	}

	for role, want := range cases {
		if got := IsOrgManager(role); got != want {
			t.Errorf("IsOrgManager(%q) = %v, want %v", role, got, want)
		}
	}
}
