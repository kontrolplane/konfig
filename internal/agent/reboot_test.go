package agent

import (
	"errors"
	"strings"
	"testing"
)

// `reboot` exists because `command "reboot"` reports the wrong thing: the
// connection dies mid-command, so a coordinated patch run cannot tell "the host
// rebooted as asked" from "the command did not work". Everything tested here is
// about that ordering and about refusing to act on a guess.

// The refusal that matters most: konfig will not take a host down because it
// could not tell whether it needed to.
func TestRebootRequiredRefusesWhenItCannotTell(t *testing.T) {

	// A host konfig cannot read is simulated by pointing the marker paths at
	// nothing and hiding the rpm-family tool; on a host with a package manager
	// konfig knows, the answer is knowable and this case does not arise.
	previous := rebootRequiredPaths
	rebootRequiredPaths = []string{"/nonexistent/konfig-reboot-required"}
	t.Cleanup(func() { rebootRequiredPaths = previous })

	_, known := rebootRequired()
	if known {
		// On a Debian-family host the absence of the marker *is* the answer, so the
		// refusal cannot be exercised here. Skip rather than assert the opposite.
		t.Skip("this host can determine whether a reboot is needed, so the refusal does not apply")
	}

	if _, err := applyReboot(map[string]interface{}{"required": true}); !errors.Is(err, errCannotTellIfRebootNeeded) {
		t.Errorf("err = %v, want a refusal to reboot on a guess", err)
	}
}

// A host that does not need a reboot is left alone, and says so.
func TestRebootRequiredIsANoOpOnAHostThatDoesNotNeedOne(t *testing.T) {

	previous := rebootRequiredPaths
	rebootRequiredPaths = []string{"/nonexistent/konfig-reboot-required"}
	t.Cleanup(func() { rebootRequiredPaths = previous })

	if _, known := rebootRequired(); !known {
		t.Skip("this host cannot determine whether a reboot is needed")
	}

	result, err := applyReboot(map[string]interface{}{"required": true})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result, "no reboot required") {
		t.Errorf("result = %q, want it to say the host was left alone", result)
	}
}

// The deferred holder is the fix for a bug the connected agent never had and the
// one-shot applier - which is how an ssh_host reboots - always did: a bare
// goroutine is killed by the process exiting, so every host reported "rebooting"
// and none of them did.
func TestADeferredActionIsWaitedForRatherThanLost(t *testing.T) {

	holder := &deferred{}

	ran := make(chan struct{})
	holder.run(func() error {
		close(ran)
		return nil
	})

	if failed := holder.wait(); len(failed) != 0 {
		t.Errorf("wait reported %v", failed)
	}
	select {
	case <-ran:
	default:
		t.Error("wait returned before the action ran, which is how a reboot goes missing")
	}
}

// A deferred failure has to reach the caller: it is the one thing the result
// could no longer carry, because the result was sent before the action ran.
func TestADeferredFailureIsReported(t *testing.T) {

	holder := &deferred{}
	holder.run(func() error { return errors.New("access denied") })

	failed := holder.wait()
	if len(failed) != 1 || !strings.Contains(failed[0].Error(), "access denied") {
		t.Errorf("wait reported %v, want the failure", failed)
	}

	// And the failures are not reported twice: a second wait on a drained holder
	// is clean, so a long-lived agent does not accumulate one host's history.
	if again := holder.wait(); len(again) != 0 {
		t.Errorf("a drained holder reported %v", again)
	}
}

// The command is picked from what the host has, so a container without systemd
// still reboots and a host with nothing says so rather than reporting success.
func TestRebootPicksACommandTheHostHas(t *testing.T) {

	command, _, err := rebootCommand()
	if err != nil {
		// A host with none of the three is legitimate (a scratch container), and the
		// refusal is the right answer there.
		if !errors.Is(err, errNoWayToReboot) {
			t.Errorf("err = %v, want the no-way-to-reboot refusal", err)
		}
		return
	}
	switch command {
	case "systemctl", "shutdown", "reboot":
	default:
		t.Errorf("picked %q, which is not a way to reboot", command)
	}
}
