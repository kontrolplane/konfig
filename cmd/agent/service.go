package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyService converges a service described by an ad-hoc task payload.
func applyService(payload map[string]interface{}) (string, error) {

	service := types.Service{
		Name:   stringField(payload, "name"),
		Ensure: stringField(payload, "ensure"),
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
// or stopped). It checks the current state first, and in test mode reports
// without changing anything.
func applyServiceResource(service types.Service, test bool) (bool, string, error) {

	if service.Name == "" {
		return false, "", fmt.Errorf("service resource is missing a name")
	}

	ensure := service.Ensure
	if ensure == "" {
		ensure = "running"
	}

	manager, err := detectServiceManager()
	if err != nil {
		return false, "", err
	}

	running := manager.serviceRunning(service.Name)

	switch ensure {
	case "running":
		if running {
			return false, "", nil
		}
		if test {
			return true, "would start", nil
		}
		err = manager.start(service.Name)

	case "stopped":
		if !running {
			return false, "", nil
		}
		if test {
			return true, "would stop", nil
		}
		err = manager.stop(service.Name)

	default:
		return false, "", fmt.Errorf("service resource has invalid ensure %q", ensure)
	}
	if err != nil {
		return false, "", err
	}

	return true, "", nil
}

// restartService restarts a running service; used to satisfy a watch requisite
// when a watched resource changed.
func restartService(service types.Service, test bool) (bool, string, error) {

	if test {
		return true, "would restart (watch)", nil
	}

	manager, err := detectServiceManager()
	if err != nil {
		return false, "", err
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

// ponytail: systemd/OpenRC/SysV cover the common Linux hosts; add more init
// systems here when a target needs one.
var serviceManagers = []serviceManager{serviceManagerSystemd, serviceManagerOpenRC, serviceManagerSysV}

// detectServiceManager returns the supported service manager to drive on this
// host: the first one on PATH, skipping systemd when it is installed but not the
// running init.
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
	// Name what was looked for: the usual cause is a container or macOS host with
	// no init system, where `service` resources cannot converge.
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
		err := exec.Command(string(m), "is-active", "--quiet", name).Run()
		return err == nil

	case serviceManagerOpenRC:
		err := exec.Command(string(m), name, "status").Run()
		return err == nil

	default:
		err := exec.Command(string(m), name, "status").Run()
		return err == nil
	}
}

// start starts the service (and enables it on systemd so it survives reboots).
func (m serviceManager) start(name string) error {

	err := m.control("start", name)
	if err != nil {
		return err
	}

	if m == serviceManagerSystemd {
		// Enable is best-effort: a running service is the goal, boot-persistence
		// is a bonus that not every unit supports.
		_ = exec.Command(string(m), "enable", name).Run()
	}

	return nil
}

// stop stops the service.
func (m serviceManager) stop(name string) error {
	return m.control("stop", name)
}

// control runs a start/stop action against the service manager, whose argument
// order differs between systemd (verb first) and OpenRC/SysV (service first).
func (m serviceManager) control(action, name string) error {

	var command *exec.Cmd
	if m == serviceManagerSystemd {
		command = exec.Command(string(m), action, name)
	} else {
		command = exec.Command(string(m), name, action)
	}

	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s %s: %v: %s", m, name, action, err, string(output))
	}

	return nil
}
