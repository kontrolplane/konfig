package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Every command the agent runs is bounded.
//
// Nothing that left the process had a deadline before this. A converge runs
// inline on the single NATS subscription callback, so one `apt-get` blocked on the
// dpkg lock, one `systemctl` waiting on a unit that never settles, or one `git`
// prompting for credentials stopped the agent from processing any further task,
// for as long as the host stayed up. The agent kept heartbeating throughout, so
// the fleet showed it online and idle rather than stuck, and the only way out was
// to notice and restart it by hand.
//
// The default is deliberately generous: a package install over a slow mirror is
// legitimately minutes long, and killing real work is a worse failure than waiting
// for it. What the bound buys is that a hang ends, is reported as a timeout naming
// the command, and leaves the agent able to take the next task.
const defaultCommandTimeout = 15 * time.Minute

// commandTimeoutEnv raises or lowers the bound for a fleet whose commands are
// slower than that, so the escape hatch does not require a rebuild.
const commandTimeoutEnv = "KONFIG_COMMAND_TIMEOUT"

// commandTimeout is the deadline every agent command runs under.
//
// Seconds, matching the other duration knobs the deployment exposes
// (DRIFT_INTERVAL, JWT_TOKEN_EXPIRY). A value that does not parse, or is
// not positive, falls back rather than leaving the agent unbounded.
func commandTimeout() time.Duration {

	raw := strings.TrimSpace(os.Getenv(commandTimeoutEnv))
	if raw == "" {
		return defaultCommandTimeout
	}

	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds <= 0 {
		return defaultCommandTimeout
	}

	return time.Duration(seconds) * time.Second
}

// runCommand runs a command under the agent's deadline and returns an error that
// includes the combined output on failure, so state reports carry the tool's own
// message.
func runCommand(name string, args ...string) error {
	_, err := runCommandOutput(name, args...)
	return err
}

// runCommandOutput is runCommand for the callers that need what the command
// printed. Both share one deadline and one error shape.
// CommandContext kills the process when the deadline passes, but without
// WaitDelay a child that ignores the kill, or holds the pipes open, can still
// block the wait - which is the hang this exists to end. The kill also has to
// reach what the command started rather than only the command itself, or a
// shell's grandchild outlives the deadline konfig reported. The deadline is the
// interesting failure and exec reports it as a plain "signal: killed" without
// saying why, which is unreadable in a converge report, so the error names the
// bound and how to raise it.
func runCommandOutput(name string, args ...string) ([]byte, error) {

	timeout := commandTimeout()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	command := exec.CommandContext(ctx, name, args...)
	command.WaitDelay = 10 * time.Second
	command.Env = execEnvironment()

	killWholeGroup(command)

	// Bounded output.
	//
	// CombinedOutput accumulates everything the command prints, with nothing
	// stopping it: `konfig run command 'cat /var/log/syslog'` builds the whole
	// file in an agent budgeted at ten megabytes resident, and then tries to
	// publish it over a bus whose default limit is one. The result was a process
	// that could be made to grow without bound by a command an operator ran, and
	// a task whose result silently never arrived.
	//
	// Truncated at the front rather than the back: when a command fails, what
	// went wrong is almost always in the last lines, and the error message this
	// builds quotes the tail.
	bounded := &boundedBuffer{limit: maximumCommandOutput}
	command.Stdout = bounded
	command.Stderr = bounded

	err := command.Run()
	output := bounded.Bytes()
	if err == nil {
		return output, nil
	}

	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return output, fmt.Errorf("%s %s: timed out after %s (raise %s, in seconds, if this command is legitimately slower): %s",
			name, strings.Join(args, " "), timeout, commandTimeoutEnv, strings.TrimSpace(string(output)))
	}

	return output, fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, strings.TrimSpace(string(output)))
}

// maximumCommandOutput caps what one command may return.
//
// Big enough for any diagnostic worth reading - a failing unit's journal
// excerpt, a package manager's complaint - and small enough to stay well inside
// both the agent's memory budget and the message bus's payload limit, with room
// for the JSON the report is wrapped in.
const maximumCommandOutput = 256 << 10

// maximumProbeOutput caps what a read-only probe may return.
//
// The work path was bounded and the probe path was not, which is backwards:
// probeOutput hands stdout to the stdlib's unbounded bytes.Buffer, and
// factsFromDirectory runs every executable in /etc/konfig/facts.d through it on a
// timer, on the heartbeat goroutine. A fact script that prints in a loop filled
// memory at pipe speed for the full thirty-second probe window - hundreds of
// megabytes into a process budgeted at ten - and the same shape covers
// queryPackages against a large host.
//
// Smaller than the work cap because a probe's output is a parsed value: a
// version, a status word, a revision, or a package list. A megabyte is already
// far more than any of those, and anything past it is a symptom rather than an
// answer.
const maximumProbeOutput = 1 << 20

// boundedBuffer keeps the last limit bytes written to it.
//
// A ring rather than a truncating writer: a command that fails after printing
// megabytes of progress puts the reason in its final lines, so keeping the head
// would reliably throw away the useful part. Writes past the limit are cheap -
// the buffer never grows beyond it.
type boundedBuffer struct {
	limit    int
	buffer   []byte
	overflow bool
}

func (b *boundedBuffer) Write(data []byte) (int, error) {

	written := len(data)

	// A write of exactly the limit into an empty buffer loses nothing, so it must
	// not be reported as truncated - a "truncated" notice on complete output
	// would have a reader looking for the rest of a log that is all there.
	if len(data) >= b.limit {
		if len(data) > b.limit || len(b.buffer) > 0 {
			b.overflow = true
		}
		b.buffer = append(b.buffer[:0], data[len(data)-b.limit:]...)
		return written, nil
	}

	if len(b.buffer)+len(data) > b.limit {
		drop := len(b.buffer) + len(data) - b.limit
		b.buffer = append(b.buffer[:0], b.buffer[drop:]...)
		b.overflow = true
	}

	b.buffer = append(b.buffer, data...)
	return written, nil
}

// Bytes returns what was kept, with a note when anything was dropped so a reader
// is never shown a partial log as if it were the whole one.
func (b *boundedBuffer) Bytes() []byte {
	if !b.overflow {
		return b.buffer
	}
	notice := fmt.Sprintf("[konfig: output truncated to the last %d bytes]\n", b.limit)
	return append([]byte(notice), b.buffer...)
}

// commandExists reports whether a binary is on the host's PATH.
func commandExists(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

// probeTimeout bounds the commands konfig runs to *read* the host: is-active,
// dpkg-query, rpm -q, rev-parse, sysctl -n. Each of those answers in
// milliseconds when the host is healthy, so a separate, much shorter bound than
// the work commands is the honest one: a probe that has not answered in half a
// minute is a symptom (a hung systemd, a corrupt package database), and waiting
// the full work timeout on it only delays saying so.
const probeTimeout = 30 * time.Second

// probeOutput runs a read-only command and returns its standard output.
//
// Standard output only, deliberately: every caller parses what comes back (a
// version, a status word, a revision), and folding stderr in would put a
// warning line into a value comparison.
func probeOutput(name string, args ...string) ([]byte, error) {

	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout)
	defer cancel()

	command := exec.CommandContext(ctx, name, args...)
	command.WaitDelay = 5 * time.Second
	command.Env = execEnvironment()

	// Its own process group, for the reason runCommandOutput needs one: the kill
	// on the deadline has to reach what the command started, not only the command.
	// Mostly theoretical for a probe, which is a direct binary - except that
	// factsFromDirectory runs operator-supplied executables through probeOutput on
	// every heartbeat, and a fact script is very plausibly a shell that forks.
	killWholeGroup(command)

	stdout := &boundedBuffer{limit: maximumProbeOutput}
	command.Stdout = stdout

	err := command.Run()
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return stdout.Bytes(), fmt.Errorf("%s %s: timed out after %s", name, strings.Join(args, " "), probeTimeout)
	}

	return stdout.Bytes(), err
}

// probeSucceeds runs a read-only command whose exit code is the answer.
func probeSucceeds(name string, args ...string) bool {

	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout)
	defer cancel()

	command := exec.CommandContext(ctx, name, args...)
	command.WaitDelay = 5 * time.Second
	command.Env = execEnvironment()

	// Its own process group, for the reason runCommandOutput needs one: the kill
	// on the deadline has to reach what the command started, not only the command.
	// Mostly theoretical for a probe, which is a direct binary - except that
	// factsFromDirectory runs operator-supplied executables through probeOutput on
	// every heartbeat, and a fact script is very plausibly a shell that forks.
	killWholeGroup(command)

	return command.Run() == nil
}

// probeCombined runs a read-only command and returns stdout and stderr together,
// for the one caller that reads a word systemd prints on either.
func probeCombined(name string, args ...string) ([]byte, error) {

	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout)
	defer cancel()

	command := exec.CommandContext(ctx, name, args...)
	command.WaitDelay = 5 * time.Second
	command.Env = execEnvironment()

	// Its own process group, for the reason runCommandOutput needs one: the kill
	// on the deadline has to reach what the command started, not only the command.
	// Mostly theoretical for a probe, which is a direct binary - except that
	// factsFromDirectory runs operator-supplied executables through probeOutput on
	// every heartbeat, and a fact script is very plausibly a shell that forks.
	killWholeGroup(command)

	combined := &boundedBuffer{limit: maximumProbeOutput}
	command.Stdout, command.Stderr = combined, combined

	err := command.Run()
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return combined.Bytes(), fmt.Errorf("%s %s: timed out after %s", name, strings.Join(args, " "), probeTimeout)
	}

	return combined.Bytes(), err
}

// commandContext and probeContext hand the same two deadlines to the callers that
// cannot use the helpers above because they wire stdin or read the two streams
// separately (crontab, the fleet `command` function). The bound lives here either
// way, so there is one place to change it and no call site quietly running
// without one.
func commandContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), commandTimeout())
}

func probeContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), probeTimeout)
}
