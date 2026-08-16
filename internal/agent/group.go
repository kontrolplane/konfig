package agent

import (
	"fmt"
	"os/user"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyGroupResource converges a group to present or absent using the host's
// groupadd/groupdel tools.
func applyGroupResource(group types.Group, test bool) (bool, string, error) {

	if group.Name == "" {
		return false, "", fmt.Errorf("group resource is missing a name")
	}

	_, lookupErr := user.LookupGroup(group.Name)
	exists := lookupErr == nil

	switch group.Ensure {
	case "present", "":
		if exists {
			return false, "", nil
		}
		if test {
			return true, "would create", nil
		}
		args := []string{}
		if group.GID != "" {
			args = append(args, "-g", group.GID)
		}
		args = append(args, group.Name)
		return true, "created", runCommand("groupadd", args...)

	case "absent":
		if !exists {
			return false, "", nil
		}
		if test {
			return true, "would remove", nil
		}
		return true, "", runCommand("groupdel", group.Name)

	default:
		return false, "", fmt.Errorf("group resource %q has invalid ensure %q", group.Name, group.Ensure)
	}
}
