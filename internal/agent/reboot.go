package agent

import (
	"errors"
	"log/slog"
	"sync"
	"time"
)

// Rebooting a host, as a fleet function.
//
// It exists because the alternative is `command "reboot"`, and that reports the
// wrong thing: the connection dies mid-command, so the task fails, and a
// coordinated patch run cannot tell "the host rebooted as asked" from "the
// command did not work". A function that means it can reply first and then go
// down, which is the only order in which the reply arrives.

// The two refusals, named so the message an operator reads is the same wherever
// it surfaces.
var (
	errCannotTellIfRebootNeeded = errors.New("konfig cannot tell whether this host needs a reboot, so it will not take it down on a guess")
	errNoWayToReboot            = errors.New("this host has no systemctl, shutdown or reboot command")
)

// rebootDelay is how long the agent waits before pulling the floor out from
// under itself. Long enough for the result message to have left the process and
// crossed to the controlplane, short enough that nobody watching wonders whether
// the reboot took.
const rebootDelay = 2 * time.Second

// applyReboot restarts the host.
//
// With `required = true` it restarts only a host that says it needs to, and it
// re-reads that from the host rather than trusting the `reboot_required` fact:
// the fact is on an hour-long cache refreshed in the background (see patch.go),
// which is exactly the wrong freshness for a decision taken seconds after an
// upgrade. Asking the host directly is the difference between rebooting the
// machines that need it and rebooting whatever needed it an hour ago.
func applyReboot(payload map[string]interface{}) (string, error) {

	onlyIfRequired := false
	if value, ok := payload["required"].(bool); ok {
		onlyIfRequired = value
	}

	if onlyIfRequired {
		required, known := rebootRequired()
		if !known {
			// Refusing is the honest answer: konfig cannot tell on this host, and
			// rebooting anyway would be taking a machine down on a guess.
			return "", errCannotTellIfRebootNeeded
		}
		if !required {
			return "no reboot required", nil
		}
	}

	command, args, err := rebootCommand()
	if err != nil {
		return "", err
	}

	// After the reply, not before it. The result is published by the caller once
	// this returns, so the reboot has to happen after this function does - a reboot
	// issued inline would take the process down with the answer still in it, and
	// the task would sit as running until the timeout swept it.
	//
	// Registered rather than simply spawned, because the two callers exit
	// differently. A connected agent's process outlives the task and the goroutine
	// fires on its own; the one-shot applier - which is how an ssh_host reboots -
	// prints its result and *returns*, so a bare goroutine would be killed by the
	// process exiting and the reboot would never happen. That failure is silent in
	// the worst way: every host reports "rebooting" and none of them do.
	deferredActions.run(func() error {
		time.Sleep(rebootDelay)
		slog.Info("rebooting as instructed", slog.String("command", command))
		if err := runCommand(command, args...); err != nil {
			slog.Error("the reboot konfig reported failed", slog.Any("error", err))
			return err
		}
		return nil
	})

	return "rebooting", nil
}

// What `reboot` reports, and what it does not.
//
// It reports the **instruction**, not the outcome, and that is a limit rather
// than an oversight. The result has to be sent before the machine goes down or it
// never arrives, so by the time the reboot succeeds or fails there is nothing
// left to say it on: over ssh a successful reboot and a failed one are a dropped
// connection and a live one carrying a message that already said "rebooting". A
// failure is logged on the host and, in one-shot mode, printed on stderr, and
// that is as far as reporting reaches.
//
// What closes the loop is observation rather than reporting: a step's health gate
// waits for the host to be heard from again and to converge green (see
// internal/controlplane/healthgate.go), and `required = true` checks before acting
// so the common failure - a host that cannot reboot - is refused up front instead
// of being reported wrongly afterwards.

// deferredActions holds work a task registered to happen *after* its result has
// been reported.
//
// One shared holder rather than a return value on the applier: only a reboot
// needs this today, and threading a "and then do this" through the task switch
// and both of its callers would put the concept in eight signatures to serve one
// of them.
var deferredActions = &deferred{}

type deferred struct {
	group sync.WaitGroup

	mutex sync.Mutex
	// failed is what an action reported, kept so the one-shot applier can say on
	// stderr what it could no longer say in its result.
	failed []error
}

// run starts the action in the background and records that it is outstanding.
func (d *deferred) run(action func() error) {

	d.group.Add(1)
	go func() {
		defer d.group.Done()
		if err := action(); err != nil {
			d.mutex.Lock()
			d.failed = append(d.failed, err)
			d.mutex.Unlock()
		}
	}()
}

// wait blocks until every registered action has finished, and returns what
// failed. Called by the one-shot applier before it exits; a connected agent never
// calls it, because its process is not about to go away.
func (d *deferred) wait() []error {

	d.group.Wait()

	d.mutex.Lock()
	defer d.mutex.Unlock()

	failed := d.failed
	d.failed = nil
	return failed
}

// rebootCommand picks the way this host restarts.
//
// systemd first because it is what an installed agent runs under and it is the
// only one that logs the reboot as a clean shutdown; `shutdown -r now` is the
// portable fallback, and bare `reboot` is the last resort on a host with neither.
func rebootCommand() (string, []string, error) {

	if commandExists("systemctl") {
		return "systemctl", []string{"reboot"}, nil
	}
	if commandExists("shutdown") {
		return "shutdown", []string{"-r", "now"}, nil
	}
	if commandExists("reboot") {
		return "reboot", nil, nil
	}
	return "", nil, errNoWayToReboot
}
