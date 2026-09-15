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

	existing, lookupErr := user.LookupGroup(group.Name)
	exists := lookupErr == nil

	switch group.Ensure {
	case "present", "":
		if exists {
			// A declared gid is converged, not only used at creation.
			//
			// `present` used to return the moment the group existed, and GID was
			// only ever passed to groupadd - so a group whose gid had drifted, or
			// one that pre-existed with a different gid, was reported converged
			// forever. That is the mirror of the usual idempotency bug and worse
			// for it: a false `unchanged` makes "is my fleet converged?"
			// unanswerable in the direction where nobody goes looking.
			//
			// It also matters for users. buildNodes deliberately orders groups
			// before users so a user's primary gid resolves to a group that
			// already exists - which is only worth doing if the group is at the
			// gid the document asked for.
			if group.GID == "" || group.GID == existing.Gid {
				return false, "", nil
			}
			if test {
				return true, "would set the gid", nil
			}
			if err := requireTool("group", group.Name, "groupmod"); err != nil {
				return false, "", err
			}
			if err := runCommand("groupmod", "-g", group.GID, group.Name); err != nil {
				return false, "", err
			}
			return true, fmt.Sprintf("gid %s -> %s", existing.Gid, group.GID), nil
		}
		if test {
			return true, "would create", nil
		}
		args := []string{}
		if group.GID != "" {
			args = append(args, "-g", group.GID)
		}
		args = append(args, group.Name)
		if err := requireTool("group", group.Name, "groupadd"); err != nil {
			return false, "", err
		}
		return true, "created", runCommand("groupadd", args...)

	case "absent":
		if !exists {
			return false, "", nil
		}
		if test {
			return true, "would remove", nil
		}
		if err := requireTool("group", group.Name, "groupdel"); err != nil {
			return false, "", err
		}
		return true, "", runCommand("groupdel", group.Name)

	default:
		return false, "", fmt.Errorf("group resource %q has invalid ensure %q", group.Name, group.Ensure)
	}
}
