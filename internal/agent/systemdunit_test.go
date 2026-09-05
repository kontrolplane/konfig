package agent

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The suffix rule is the one piece of guessing this resource does, so it is
// pinned in both directions: a bare name is a service, and a name that already
// names its type is left exactly as written. Getting it wrong would have konfig
// write "backup.timer.service", which systemd would never start.
func TestABareNameIsAService(t *testing.T) {

	cases := map[string]string{
		"myapp":             "myapp.service",
		"myapp.service":     "myapp.service",
		"backup.timer":      "backup.timer",
		"app.socket":        "app.socket",
		"multi-user.target": "multi-user.target",
		"srv-data.mount":    "srv-data.mount",
		// A dot that is part of the name rather than a type suffix: konfig must not
		// treat ".io" as a unit type and leave the unit unstartable.
		"registry.io": "registry.io.service",
	}

	for name, want := range cases {
		if got := (types.SystemdUnit{Name: name}).UnitName(); got != want {
			t.Errorf("%q resolved to %q, want %q", name, got, want)
		}
	}
}

// The default path is /etc/systemd/system, which is where an operator's own units
// belong: /usr/lib is the package manager's, and writing there would have konfig
// fight the next package upgrade.
func TestTheDefaultUnitPathIsTheOperatorDirectory(t *testing.T) {

	if got := (types.SystemdUnit{Name: "myapp"}).UnitPath(); got != "/etc/systemd/system/myapp.service" {
		t.Errorf("default unit path is %q", got)
	}
	if got := (types.SystemdUnit{Name: "myapp", Path: "/run/systemd/system/myapp.service"}).UnitPath(); got != "/run/systemd/system/myapp.service" {
		t.Errorf("a declared path was not honoured: %q", got)
	}
}

// daemon_reload defaults to on. A changed unit systemd has not re-read is a host
// running something other than what its document says, with nothing reporting it,
// so opting out has to be a decision the document states.
func TestDaemonReloadDefaultsToOn(t *testing.T) {

	if !(types.SystemdUnit{Name: "myapp"}).Reloads() {
		t.Error("daemon-reload did not default to on")
	}
	off := false
	if (types.SystemdUnit{Name: "myapp", DaemonReload: &off}).Reloads() {
		t.Error("daemon_reload = false was ignored")
	}
}

// `systemd_unit` used to reduce `systemctl is-enabled` to a bool of its own,
// beside the three-state classification the `service` resource already had. The
// two disagreed - a masked unit, a generated one - and the bool could not express
// "there is no enablement here to converge", which is how a declaration this host
// cannot enforce came to be reported as satisfied with nothing said.
func TestAStaticUnitSaysTheDeclarationIsInert(t *testing.T) {

	on, off := true, false
	static := classifySystemdEnablement("static")

	// The case the whole item is about: asking for what the host already is, by
	// something other than konfig. Nothing to do, and it has to say so.
	changed, action, note, err := convergeUnitEnablement(
		types.SystemdUnit{Name: "myapp", Enabled: &on}, "myapp.service", static, true)
	if err != nil || changed || action != "" {
		t.Fatalf("changed=%v action=%q err=%v, want a silent no-op", changed, action, err)
	}
	if note == "" || !strings.Contains(note, "[Install]") {
		t.Errorf("note = %q, want it to name why nothing enforces this", note)
	}

	// The other side of the same unit cannot be honoured at all, which is an
	// error rather than a note: konfig cannot disable a static unit.
	if _, _, _, err := convergeUnitEnablement(
		types.SystemdUnit{Name: "myapp", Enabled: &off}, "myapp.service", static, true); err == nil {
		t.Error("enabled = false on a static unit was accepted")
	}

	// And an undeclared enablement gets neither: nothing was asked, so there is
	// nothing to report. This is what keeps a `.timer` paired with a oneshot
	// `.service` quiet.
	_, _, note, err = convergeUnitEnablement(types.SystemdUnit{Name: "myapp"}, "myapp.service", static, true)
	if err != nil || note != "" {
		t.Errorf("an undeclared enablement produced note=%q err=%v", note, err)
	}
}

// A declaration konfig *can* honour still converges, which is the half the note
// must not have broken.
func TestADisabledUnitIsStillEnabled(t *testing.T) {

	on := true

	changed, action, note, err := convergeUnitEnablement(
		types.SystemdUnit{Name: "myapp", Enabled: &on}, "myapp.service",
		classifySystemdEnablement("disabled"), true)
	if err != nil {
		t.Fatal(err)
	}
	if !changed || action != "enabled" || note != "" {
		t.Errorf("changed=%v action=%q note=%q, want a plain enable", changed, action, note)
	}
}

// A resource that both did something and could not enforce something else has to
// report both, not only the half that moved.
func TestANoteRidesAlongsideWhatChanged(t *testing.T) {

	if got := withNote("written, reloaded", "enabled = true is not enforced here: because"); got != "written, reloaded; enabled = true is not enforced here: because" {
		t.Errorf("message = %q", got)
	}
	if got := withNote("", "a note"); got != "a note" {
		t.Errorf("a note with nothing beside it = %q", got)
	}
	if got := withNote("written", ""); got != "written" {
		t.Errorf("a message with no note = %q", got)
	}
}

func TestUnitMessageReadsAsASequence(t *testing.T) {

	if got := unitMessage([]string{"written", "reloaded", "restarted"}, false); got != "written, reloaded, restarted" {
		t.Errorf("message is %q", got)
	}
	if got := unitMessage([]string{"written"}, true); got != "would be written" {
		t.Errorf("dry-run message is %q", got)
	}
	if got := unitMessage(nil, false); got != "" {
		t.Errorf("an empty action list produced %q", got)
	}
}
