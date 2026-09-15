package agent

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyService converges a service described by an ad-hoc task payload.
func applyService(payload map[string]interface{}) (string, error) {

	service := types.Service{
		Name:    stringField(payload, "name"),
		Ensure:  stringField(payload, "ensure"),
		Enabled: boolFieldPointer(payload, "enabled"),
	}

	changed, message, err := applyServiceResource(service, false)
	if err != nil {
		return "", err
	}
	if message != "" {
		return message, nil
	}
	return changedWord(changed), nil
}

// applyServiceResource converges a service to its desired ensure state (running
// or stopped) and to its boot persistence. It checks the current state first, and
// in test mode reports without changing anything.
//
// Running and enabled are two separate facts about a host, converged separately:
// a service can be running now and gone after a reboot, which is exactly the
// state an operator who ran `systemctl disable` by hand leaves behind.
// Both halves are decided before either is applied, so the report names
// everything this converge is about to do rather than one action at a time. A
// declaration this host cannot enforce is reported as the no-op it is, with the
// reason. The message is the past tense of what was done - "started", "started
// and enabled", or "disabled" on its own when the service was already in the
// right run state.
func applyServiceResource(service types.Service, test bool) (bool, string, error) {

	if service.Name == "" {
		return false, "", fmt.Errorf("service resource is missing a name")
	}

	ensure := service.Ensure
	if ensure == "" {
		ensure = "running"
	}
	if ensure != "running" && ensure != "stopped" {
		return false, "", fmt.Errorf("service resource has invalid ensure %q", ensure)
	}

	manager, err := detectServiceManager()
	if err != nil {
		return false, "", err
	}

	var actions []string

	running := manager.serviceRunning(service.Name)
	switch {
	case ensure == "running" && !running:
		actions = append(actions, "start")
	case ensure == "stopped" && running:
		actions = append(actions, "stop")
	}

	enableAction, note, err := manager.enablementAction(service)
	if err != nil {
		return false, "", err
	}
	if enableAction != "" {
		actions = append(actions, enableAction)
	}

	if len(actions) == 0 {
		return false, note, nil
	}
	if test {
		return true, withNote("would "+strings.Join(actions, " and "), note), nil
	}

	for _, action := range actions {
		switch action {
		case "start":
			err = manager.start(service.Name)
		case "stop":
			err = manager.stop(service.Name)
		case "enable":
			err = manager.setEnabled(service.Name, true)
		case "disable":
			err = manager.setEnabled(service.Name, false)
		}
		if err != nil {
			return false, "", err
		}
	}

	return true, withNote(pastTense(actions), note), nil
}

// withNote appends an inert-declaration note to what a converge did, so a
// resource that both changed something and could not enforce something else
// reports both rather than only the half that moved.
func withNote(message, note string) string {

	switch {
	case note == "":
		return message
	case message == "":
		return note
	default:
		return message + "; " + note
	}
}

// pastTense renders the actions a converge took as the words a report uses.
func pastTense(actions []string) string {

	words := make([]string, 0, len(actions))
	for _, action := range actions {
		switch action {
		case "start":
			words = append(words, "started")
		case "stop":
			words = append(words, "stopped")
		case "enable":
			words = append(words, "enabled")
		case "disable":
			words = append(words, "disabled")
		default:
			words = append(words, action)
		}
	}

	return strings.Join(words, " and ")
}

// restartService restarts a running service; used to satisfy a watch requisite
// when a watched resource changed.
func restartService(service types.Service, test bool) (bool, string, error) {

	// A service the document says must be stopped is not restarted when something
	// it watches changes.
	//
	// The refresh used to ignore Ensure entirely, so `ensure = "stopped"` with a
	// `watch` ended the run with the service *running*: apply stopped it, the
	// watch fired, and the refresh started it again - reported as
	// "restarted (watch)", on a resource whose whole declaration was that it must
	// not run. Refreshing a stopped service is a contradiction, not a refresh.
	if service.Ensure == "stopped" {
		return false, "", nil
	}

	if test {
		return true, "would restart (watch)", nil
	}

	manager, err := detectServiceManager()
	if err != nil {
		return false, "", err
	}

	// One `restart` where systemd has one, rather than stop-then-start.
	//
	// The pair is not atomic: it widens the downtime window, and a failure
	// between the two halves leaves the service down with the resource reporting
	// an error about the start. On SysV it is worse - `service X stop` against an
	// already-stopped unit exits non-zero on many scripts, which failed the whole
	// resource for a service that was simply not running. systemd's `restart`
	// starts a stopped unit rather than failing, which is exactly the semantic a
	// watch refresh wants.
	if manager == serviceManagerSystemd {
		if err := manager.control("restart", service.Name); err != nil {
			return false, "", err
		}
		return true, "restarted (watch)", nil
	}

	err = manager.stop(service.Name)
	if err != nil {
		return false, "", err
	}

	err = manager.start(service.Name)
	if err != nil {
		return false, "", err
	}

	return true, "restarted (watch)", nil
}

// serviceManager names the host's init system and the binary that drives it.
type serviceManager string

const (
	serviceManagerSystemd serviceManager = "systemctl"
	serviceManagerOpenRC  serviceManager = "rc-service"
	serviceManagerSysV    serviceManager = "service"
)

// note: systemd/OpenRC/SysV cover the common Linux hosts; add more init
// systems here when a target needs one.
var serviceManagers = []serviceManager{serviceManagerSystemd, serviceManagerOpenRC, serviceManagerSysV}

// detectServiceManager returns the supported service manager to drive on this
// host: the first one on PATH, skipping systemd when it is installed but not the
// running init.
//
// Name what was looked for: the usual cause is a container or macOS host
// with no init system, where `service` resources cannot converge.
func detectServiceManager() (serviceManager, error) {

	onPath := func(m serviceManager) bool {
		_, err := exec.LookPath(string(m))
		return err == nil
	}
	if manager, ok := selectServiceManager(onPath, systemdBooted()); ok {
		return manager, nil
	}

	names := make([]string, len(serviceManagers))
	for i, manager := range serviceManagers {
		names[i] = string(manager)
	}
	return "", fmt.Errorf("no usable init system (looked for %s)", strings.Join(names, ", "))
}

// selectServiceManager picks the first available manager, skipping systemd when
// it is not the booted init: systemctl is often present in a container where
// systemd is not PID 1, and using it there fails with "System has not been
// booted with systemd". In that case the SysV `service` fallback is what works.
func selectServiceManager(onPath func(serviceManager) bool, systemdBooted bool) (serviceManager, bool) {
	for _, manager := range serviceManagers {
		if !onPath(manager) {
			continue
		}
		if manager == serviceManagerSystemd && !systemdBooted {
			continue
		}
		return manager, true
	}
	return "", false
}

// systemdBooted reports whether systemd is the running init. This is the
// standard sd_booted check: /run/systemd/system exists only when systemd booted
// the host, so it is false in a plain container even with systemctl installed.
func systemdBooted() bool {
	info, err := os.Stat("/run/systemd/system")
	return err == nil && info.IsDir()
}

// serviceRunning reports whether the named service is currently active.
func (m serviceManager) serviceRunning(name string) bool {

	switch m {
	case serviceManagerSystemd:
		active, _ := convergeUnits.running(name)
		return active

	case serviceManagerOpenRC:
		return probeSucceeds(string(m), name, "status")

	default:
		return probeSucceeds(string(m), name, "status")
	}
}

// start starts the service.
//
// It no longer enables the unit as a side effect. That was applied once, with its
// error discarded, and never checked again, so a host someone had disabled by hand
// kept reporting "unchanged" with a service that would not come back after a
// reboot. Boot persistence is its own decision now (enablementAction), converged
// and reported like everything else.
func (m serviceManager) start(name string) error {
	return m.control("start", name)
}

// setEnabled turns boot persistence on or off.
//
// OpenRC enables per runlevel; `default` is the one a host boots into.
func (m serviceManager) setEnabled(name string, on bool) error {

	switch m {
	case serviceManagerSystemd:
		verb := "disable"
		if on {
			verb = "enable"
		}
		defer convergeUnits.invalidate(name)
		return runCommand(string(m), verb, name)
	case serviceManagerOpenRC:
		verb := "del"
		if on {
			verb = "add"
		}
		return runCommand("rc-update", verb, name, "default")
	default:
		return fmt.Errorf("%s cannot change boot persistence for %q", m, name)
	}
}

// serviceEnablement is what a host reports about one service's boot persistence.
type serviceEnablement struct {
	enabled bool
	// changeable is whether enable/disable can move it. A systemd unit with no
	// [Install] section cannot be enabled, and a masked one cannot be either.
	changeable bool
	// reason explains an unchangeable or unreadable state, for the error a
	// declaration deserves.
	reason string
	// known is whether this manager can report boot persistence at all.
	known bool
}

// enablement reads the service's current boot persistence.
//
// is-enabled exits non-zero for anything that is not enabled and prints the
// state either way, so the word is what matters, not the exit code. SysV
// hosts express enablement through chkconfig or update-rc.d, which disagree
// on everything including whether they exist. konfig does not guess: a
// declaration says so (enablementAction), and an undeclared one leaves the
// host alone.
func (m serviceManager) enablement(name string) serviceEnablement {

	switch m {
	case serviceManagerSystemd:
		return convergeUnits.enablement(name)

	case serviceManagerOpenRC:
		output, err := probeOutput("rc-update", "show", "default")
		if err != nil {
			return serviceEnablement{reason: "rc-update show default failed"}
		}
		return serviceEnablement{enabled: openrcEnabled(string(output), name), changeable: true, known: true}

	default:
		return serviceEnablement{reason: "no boot-persistence command konfig knows"}
	}
}

// classifySystemdEnablement reads the word `systemctl is-enabled` prints.
//
// The states that matter are the two konfig can move (enabled, disabled) and the
// ones it must not keep trying to: `static` and `generated` units have no
// [Install] section, so enabling them fails, and reporting them as drift would
// churn a resource on every converge forever. They count as satisfied, since such
// a unit is available whenever something pulls it in.
//
// A newer systemd can print a word this agent has never heard of. Guessing
// which side of enabled it falls on is how a fleet gets told it is fine on
// the strength of a word nobody read, so it stays unknown.
func classifySystemdEnablement(word string) serviceEnablement {

	switch word {
	case "enabled", "enabled-runtime", "alias", "indirect":
		return serviceEnablement{enabled: true, changeable: true, known: true}
	case "disabled":
		return serviceEnablement{enabled: false, changeable: true, known: true}
	case "static", "generated", "transient":
		return serviceEnablement{enabled: true, known: true, reason: "the unit has no [Install] section, so it cannot be enabled or disabled"}
	case "masked", "masked-runtime":
		return serviceEnablement{enabled: false, known: true, reason: "the unit is masked"}
	case "":
		return serviceEnablement{reason: "systemctl reported no enablement state"}
	default:
		return serviceEnablement{reason: "systemctl reported an unknown state " + strconv.Quote(word)}
	}
}

// openrcEnabled reports whether `rc-update show default` lists the service. Its
// output is one service per line as "<name> | <runlevels>", indented.
func openrcEnabled(output, name string) bool {

	for _, line := range strings.Split(output, "\n") {
		service, _, found := strings.Cut(line, "|")
		if !found {
			continue
		}
		if strings.TrimSpace(service) == name {
			return true
		}
	}

	return false
}

// enablementAction returns the action needed to bring boot persistence in line
// with the declaration: "enable", "disable", or "" when nothing is needed.
func (m serviceManager) enablementAction(service types.Service) (string, string, error) {

	want, declared := service.BootPersistent()
	return enablementDecision("service", service.Name, want, declared, m.enablement(service.Name))
}

// enablementDecision resolves a declared boot persistence against what the host
// reports: the action to take, a note when the declaration is inert here, or an
// error when it cannot be honoured at all.
//
// The note is the whole point of it existing. A `static` or `indirect` unit
// counts as enabled - it has no [Install] section and is available whenever
// something pulls it in - so a declaration asking for exactly that was reported
// as satisfied and said nothing, and an operator read "unchanged" as "konfig is
// enforcing this". It is not: nothing on this host is, and if the unit's vendor
// changes its mind in the next release konfig will not notice. Right verdict,
// wrong words, so the words are now there.
//
// It stays an `unchanged` verdict rather than becoming a fifth one. The four
// verdicts are exhaustive and add up to the resources in a run, which is the
// invariant that makes a summary checkable against the lines under it, and this
// is the same shape as a satisfied guard: a resource that did nothing, and why.
//
// An explicit `enabled` is a request, so a host that cannot honour it is an
// error. An unset one is only an implication of `ensure` (see
// types.Service.BootPersistent), so the same host is left alone rather than
// failing a resource over something the declaration never asked for - and it gets
// no note either, since nothing was asked.
//
// Asked for what the host already is, by something other than konfig.
func enablementDecision(kind, name string, want, declared bool, state serviceEnablement) (string, string, error) {

	switch {
	case !state.known:
		if declared {
			return "", "", fmt.Errorf("%s resource %q declares enabled = %v, but boot persistence cannot be read on this host: %s", kind, name, want, state.reason)
		}
		return "", "", nil

	case !state.changeable:
		if !declared {
			return "", "", nil
		}
		if state.enabled != want {
			return "", "", fmt.Errorf("%s resource %q cannot be %s: %s", kind, name, enabledWord(want), state.reason)
		}
		return "", fmt.Sprintf("enabled = %v is not enforced here: %s", want, state.reason), nil

	case state.enabled == want:
		return "", "", nil

	case want:
		return "enable", "", nil

	default:
		return "disable", "", nil
	}
}

func enabledWord(enabled bool) string {
	if enabled {
		return "enabled"
	}
	return "disabled"
}

// stop stops the service.
func (m serviceManager) stop(name string) error {
	return m.control("stop", name)
}

// control runs a start/stop action against the service manager, whose argument
// order differs between systemd (verb first) and OpenRC/SysV (service first).
//
// systemd takes the verb first, OpenRC and SysV take the service first.
func (m serviceManager) control(action, name string) error {

	// The cached view of this unit is about to be wrong.
	defer convergeUnits.invalidate(name)

	if m == serviceManagerSystemd {
		return runCommand(string(m), action, name)
	}

	return runCommand(string(m), name, action)
}
