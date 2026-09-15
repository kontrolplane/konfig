package agent

import (
	"fmt"
	"os"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyKernelModuleResource ensures a kernel module is loaded or unloaded,
// checking the current state first for idempotency.
func applyKernelModuleResource(module types.KernelModule, test bool) (bool, string, error) {

	if module.Name == "" {
		return false, "", fmt.Errorf("kernel_module resource is missing a name")
	}

	loaded := moduleLoaded(module.Name)

	switch module.Ensure {
	case "present", "":
		if loaded {
			return false, "", nil
		}
		if test {
			return true, "would load", nil
		}
		if err := requireTool("kernel_module", module.Name, "modprobe"); err != nil {
			return false, "", err
		}
		return true, "", runCommand("modprobe", module.Name)

	case "absent":
		if !loaded {
			return false, "", nil
		}
		if test {
			return true, "would unload", nil
		}
		if err := requireTool("kernel_module", module.Name, "modprobe"); err != nil {
			return false, "", err
		}
		return true, "", runCommand("modprobe", "-r", module.Name)

	default:
		return false, "", fmt.Errorf("kernel_module resource %q has invalid ensure %q", module.Name, module.Ensure)
	}
}

// moduleLoaded reports whether a module appears in /proc/modules.
func moduleLoaded(name string) bool {

	data, err := os.ReadFile("/proc/modules")
	if err != nil {
		return false
	}
	return modulesContain(string(data), name)
}

// modulesContain reports whether a /proc/modules listing includes the module.
// Module names normalise dashes to underscores. Split out so it is testable.
func modulesContain(modules, name string) bool {

	want := strings.ReplaceAll(name, "-", "_")
	for _, line := range strings.Split(modules, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 1 && fields[0] == want {
			return true
		}
	}
	return false
}
