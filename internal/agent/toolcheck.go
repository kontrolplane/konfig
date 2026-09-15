package agent

import "fmt"

// The host tools konfig shells out to, and where an operator gets each one.
//
// Without this an agent on a host missing shadow-utils answered
// `useradd -u 1000 deploy: exec: "useradd": executable file not found in
// $PATH:` - which names the binary and nothing an operator can act on: not the
// resource, not the package that provides it, not whether this host can manage
// the resource at all. The systemd_unit applier already refuses this way ("needs
// systemd, which this host does not run"), and these are the same sentence about
// a different tool.
var toolProviders = map[string]string{
	"useradd":  "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"usermod":  "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"userdel":  "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"groupadd": "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"groupmod": "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"groupdel": "shadow-utils (Debian and RHEL) or shadow (Alpine)",
	"modprobe": "kmod",
}

// requireTool returns an error naming what is missing and how to get it, or nil
// when the host has the command.
//
// Checked before the command runs rather than translated afterwards, because
// exec's "not found" error is indistinguishable from a command that ran and
// exited with a message about a path - and the useful sentence is a different
// one in each case.
func requireTool(kind string, resource string, tool string) error {

	if commandExists(tool) {
		return nil
	}

	advice, known := toolProviders[tool]
	if !known {
		return fmt.Errorf("%s resource %q needs %s, which this host does not have", kind, resource, tool)
	}

	// The container case is worth its own sentence: a kernel module cannot be
	// inserted from inside one however the tooling is installed, so "install
	// kmod" would be advice that does not help.
	if tool == "modprobe" {
		return fmt.Errorf("%s resource %q needs modprobe, which this host does not have: install %s - "+
			"or, if this is a container, load the module on the host instead, since a container cannot insert one",
			kind, resource, advice)
	}

	return fmt.Errorf("%s resource %q needs %s, which this host does not have: install %s, "+
		"or manage this %s outside konfig", kind, resource, tool, advice, kind)
}
