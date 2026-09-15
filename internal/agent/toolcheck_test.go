package agent

import (
	"strings"
	"testing"
)

// The message an operator reads when a host cannot manage a resource kind at
// all.
//
// Without the preflight, a host missing shadow-utils answered `useradd -u 1000
// deploy: exec: "useradd": executable file not found in $PATH:` - which names
// the binary and nothing that can be acted on. The systemd_unit applier already
// refuses this way, and this is the same sentence about a different tool.
func TestAMissingHostToolSaysWhatToInstall(t *testing.T) {

	cases := map[string]struct {
		kind, resource, tool string
		wants                []string
	}{
		"a user on a host with no shadow-utils": {
			"user", "deploy", "useradd",
			[]string{`user resource "deploy"`, "needs useradd", "shadow-utils", "Alpine"},
		},
		"a group": {
			"group", "web", "groupadd",
			[]string{`group resource "web"`, "needs groupadd", "shadow-utils"},
		},
		"a kernel module, where installing the tool is not the answer": {
			"kernel_module", "br_netfilter", "modprobe",
			[]string{"needs modprobe", "kmod", "container cannot insert one"},
		},
	}

	for name, one := range cases {
		t.Run(name, func(t *testing.T) {

			err := requireTool(one.kind, one.resource, one.tool)
			if err == nil {
				t.Skipf("this host has %s, so there is nothing to report", one.tool)
			}

			for _, want := range one.wants {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("the message does not say %q:\n  %v", want, err)
				}
			}
			if strings.Contains(err.Error(), "$PATH") {
				t.Errorf("the raw exec error reached the operator:\n  %v", err)
			}
		})
	}
}

// A tool present on the host is not reported, so the preflight cannot become a
// second failure mode of its own.
func TestAToolThatIsPresentIsNotReported(t *testing.T) {
	if err := requireTool("cmd", "anything", "sh"); err != nil {
		t.Errorf("sh is on every host konfig runs on: %v", err)
	}
}

// Every tool named at a call site has to carry advice, or the message degrades
// to "this host does not have it" - which is where this started.
func TestEveryGatedToolNamesItsPackage(t *testing.T) {
	for _, tool := range []string{"useradd", "usermod", "userdel", "groupadd", "groupmod", "groupdel", "modprobe"} {
		if toolProviders[tool] == "" {
			t.Errorf("%s is gated at a call site and names no package to install", tool)
		}
	}
}
