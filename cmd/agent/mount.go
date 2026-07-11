package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyMountResource ensures a filesystem is mounted (or not) at the mount
// point. It checks the current state first so a converge is idempotent.
//
// ponytail: mounts at runtime only; add /etc/fstab management when the mount
// needs to survive a reboot.
func applyMountResource(mount types.Mount, test bool) (bool, string, error) {

	mounted := isMounted(mount.Name)

	switch mount.Ensure {
	case "mounted", "":
		if mounted {
			return false, "", nil
		}
		if mount.Device == "" {
			return false, "", fmt.Errorf("mount resource %q needs a device", mount.Name)
		}
		if test {
			return true, "would mount", nil
		}
		args := []string{}
		if mount.Fstype != "" {
			args = append(args, "-t", mount.Fstype)
		}
		if mount.Options != "" {
			args = append(args, "-o", mount.Options)
		}
		args = append(args, mount.Device, mount.Name)
		return true, "", runCommand("mount", args...)

	case "unmounted":
		if !mounted {
			return false, "", nil
		}
		if test {
			return true, "would unmount", nil
		}
		return true, "", runCommand("umount", mount.Name)

	default:
		return false, "", fmt.Errorf("mount resource %q has invalid ensure %q", mount.Name, mount.Ensure)
	}
}

// isMounted reports whether anything is mounted at the given path.
func isMounted(path string) bool {

	if commandExists("mountpoint") {
		return exec.Command("mountpoint", "-q", path).Run() == nil
	}

	data, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return false
	}
	return mountsContain(string(data), path)
}

// mountsContain reports whether a /proc/mounts listing has an entry mounted at
// path. Split out so the parsing is testable.
func mountsContain(mounts, path string) bool {

	for _, line := range strings.Split(mounts, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[1] == path {
			return true
		}
	}
	return false
}
