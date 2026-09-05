package agent

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestSelectServiceManager covers the systemd-booted gate: systemctl is used
// only when systemd is the running init, otherwise the SysV service fallback
// wins even though systemctl is on PATH.
func TestSelectServiceManager(t *testing.T) {
	// A Debian host/container ships systemctl and the SysV service command.
	debian := func(m serviceManager) bool {
		return m == serviceManagerSystemd || m == serviceManagerSysV
	}
	onlySystemd := func(m serviceManager) bool { return m == serviceManagerSystemd }

	cases := []struct {
		name   string
		onPath func(serviceManager) bool
		booted bool
		want   serviceManager
		wantOk bool
	}{
		{"systemd booted wins", debian, true, serviceManagerSystemd, true},
		{"systemd not booted falls back to sysv", debian, false, serviceManagerSysV, true},
		{"only systemctl but not booted: nothing usable", onlySystemd, false, "", false},
		{"only systemctl and booted", onlySystemd, true, serviceManagerSystemd, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := selectServiceManager(tc.onPath, tc.booted)
			if got != tc.want || ok != tc.wantOk {
				t.Errorf("got (%q, %v), want (%q, %v)", got, ok, tc.want, tc.wantOk)
			}
		})
	}
}

// TestBootPersistentDefault covers the third state of `enabled`: unset is an
// implication of ensure, not a request, and the two are treated differently when
// a host cannot honour them.
func TestBootPersistentDefault(t *testing.T) {
	yes, no := true, false

	cases := []struct {
		name         string
		service      types.Service
		want         bool
		wantDeclared bool
	}{
		{"running implies boot persistence", types.Service{Ensure: "running"}, true, false},
		{"stopped implies nothing about boot", types.Service{Ensure: "stopped"}, false, false},
		{"empty ensure defaults to running", types.Service{}, true, false},
		{"explicit true is a request", types.Service{Ensure: "running", Enabled: &yes}, true, true},
		{"explicit false beats the implication", types.Service{Ensure: "running", Enabled: &no}, false, true},
		{"enabled but not started", types.Service{Ensure: "stopped", Enabled: &yes}, true, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, declared := tc.service.BootPersistent()
			if got != tc.want || declared != tc.wantDeclared {
				t.Errorf("BootPersistent() = (%v, %v), want (%v, %v)", got, declared, tc.want, tc.wantDeclared)
			}
		})
	}
}

// TestClassifySystemdEnablement covers every state `systemctl is-enabled` prints.
// The two that matter most are the ones konfig must not keep trying to change: a
// static unit reads as satisfied (enabling it fails, and reporting it as drift
// would churn the resource on every converge), and an unknown word stays unknown
// rather than being guessed onto one side.
func TestClassifySystemdEnablement(t *testing.T) {
	cases := []struct {
		word           string
		wantEnabled    bool
		wantChangeable bool
		wantKnown      bool
	}{
		{"enabled", true, true, true},
		{"enabled-runtime", true, true, true},
		{"alias", true, true, true},
		{"indirect", true, true, true},
		{"disabled", false, true, true},
		{"static", true, false, true},
		{"generated", true, false, true},
		{"transient", true, false, true},
		{"masked", false, false, true},
		{"masked-runtime", false, false, true},
		{"", false, false, false},
		{"something-new", false, false, false},
	}

	for _, tc := range cases {
		t.Run(tc.word, func(t *testing.T) {
			got := classifySystemdEnablement(tc.word)
			if got.enabled != tc.wantEnabled || got.changeable != tc.wantChangeable || got.known != tc.wantKnown {
				t.Errorf("classify(%q) = %+v, want enabled=%v changeable=%v known=%v",
					tc.word, got, tc.wantEnabled, tc.wantChangeable, tc.wantKnown)
			}
			// Anything konfig cannot act on has to explain itself: the reason is
			// what an operator reads when a declaration cannot be honoured.
			if (!got.changeable || !got.known) && got.reason == "" {
				t.Errorf("classify(%q) gives no reason for a state it cannot change", tc.word)
			}
		})
	}
}

// TestOpenrcEnabled parses `rc-update show default`, whose output is indented and
// pipe-separated, so a substring match would report the wrong service.
func TestOpenrcEnabled(t *testing.T) {
	output := "" +
		"            devfs |                     sysinit\n" +
		"            nginx | default\n" +
		"        nginx-exporter | default\n" +
		"             sshd | default\n"

	for _, name := range []string{"nginx", "sshd", "nginx-exporter", "devfs"} {
		if !openrcEnabled(output, name) {
			t.Errorf("openrcEnabled(%q) = false, want true", name)
		}
	}
	for _, name := range []string{"ngin", "nx", "postgresql", ""} {
		if openrcEnabled(output, name) {
			t.Errorf("openrcEnabled(%q) = true, want false", name)
		}
	}
}

// TestPastTense renders the report wording for each combination a converge can
// take, including the pair that used to be invisible (a service already running
// whose boot persistence had drifted).
func TestPastTense(t *testing.T) {
	cases := map[string][]string{
		"started":              {"start"},
		"stopped":              {"stop"},
		"enabled":              {"enable"},
		"disabled":             {"disable"},
		"started and enabled":  {"start", "enable"},
		"stopped and disabled": {"stop", "disable"},
	}

	for want, actions := range cases {
		if got := pastTense(actions); got != want {
			t.Errorf("pastTense(%v) = %q, want %q", actions, got, want)
		}
	}
}

// TestEnablementDecision is the rule both kinds now go through, and the note is
// why it exists. A `static` unit counts as enabled - it has no [Install] section
// and is available whenever something pulls it in - so `enabled = true` against
// one was reported as satisfied and said nothing, and an operator read
// "unchanged" as "konfig is enforcing this". Nothing on the host is.
func TestEnablementDecision(t *testing.T) {

	cases := []struct {
		name       string
		want       bool
		declared   bool
		state      serviceEnablement
		wantAction string
		wantNote   bool
		wantError  bool
	}{
		{
			name: "a disabled unit is enabled", want: true, declared: true,
			state: classifySystemdEnablement("disabled"), wantAction: "enable",
		},
		{
			name: "an enabled unit is disabled", want: false, declared: true,
			state: classifySystemdEnablement("enabled"), wantAction: "disable",
		},
		{
			name: "an enabled unit asked to be enabled is silent", want: true, declared: true,
			state: classifySystemdEnablement("enabled"),
		},
		{
			// The item's case: satisfied, but not by konfig, and it has to say so.
			name: "a static unit asked to be enabled is noted", want: true, declared: true,
			state: classifySystemdEnablement("static"), wantNote: true,
		},
		{
			// A masked unit is not enabled, and `enabled = false` is satisfied by
			// something konfig did not do, which is the same shape.
			name: "a masked unit asked to be disabled is noted", want: false, declared: true,
			state: classifySystemdEnablement("masked"), wantNote: true,
		},
		{
			name: "a static unit asked to be disabled cannot be honoured", want: false, declared: true,
			state: classifySystemdEnablement("static"), wantError: true,
		},
		{
			name: "a masked unit asked to be enabled cannot be honoured", want: true, declared: true,
			state: classifySystemdEnablement("masked"), wantError: true,
		},
		{
			// Nothing was declared, so there is nothing to enforce and nothing to
			// report: an implication of `ensure` must not fail or narrate.
			name: "an undeclared enablement on a static unit is silent", want: true, declared: false,
			state: classifySystemdEnablement("static"),
		},
		{
			name: "an unreadable state with a declaration is an error", want: true, declared: true,
			state: classifySystemdEnablement("something-new"), wantError: true,
		},
		{
			name: "an unreadable state with no declaration is silent", want: true, declared: false,
			state: classifySystemdEnablement("something-new"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			action, note, err := enablementDecision("service", "myapp", tc.want, tc.declared, tc.state)
			if (err != nil) != tc.wantError {
				t.Fatalf("err = %v, wantError = %v", err, tc.wantError)
			}
			if action != tc.wantAction {
				t.Errorf("action = %q, want %q", action, tc.wantAction)
			}
			if (note != "") != tc.wantNote {
				t.Errorf("note = %q, wantNote = %v", note, tc.wantNote)
			}
			// A note that does not name the reason is no better than silence.
			if tc.wantNote && !strings.Contains(note, tc.state.reason) {
				t.Errorf("note %q does not carry the reason %q", note, tc.state.reason)
			}
		})
	}
}
