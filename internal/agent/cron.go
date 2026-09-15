package agent

import (
	"bytes"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyCronResource converges a single managed crontab entry. konfig owns the
// entry by tagging it with a marker comment, so it can be added, updated, or
// removed without disturbing the rest of the crontab.
//
// A read that failed must never be treated as "no crontab": reconciling
// from "" and writing the result replaces the user's whole crontab with
// konfig's single entry, silently deleting every unmanaged one.
func applyCronResource(cron types.Cron, test bool) (bool, string, error) {

	if cron.Name == "" {
		return false, "", fmt.Errorf("cron resource is missing a name")
	}

	current, err := readCrontab(cron.User)
	if err != nil {
		return false, "", fmt.Errorf("cron resource %q: %w", cron.Name, err)
	}

	updated := reconcileCrontab(current, cron)

	if updated == current {
		return false, "", nil
	}

	if test {
		if cron.Ensure == "absent" {
			return true, "would remove", nil
		}
		return true, "would change", nil
	}

	if err := writeCrontab(cron.User, updated); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// reconcileCrontab returns the crontab content with the resource's marked entry
// added, updated, or removed. It is pure so it can be tested without a crontab.
func reconcileCrontab(current string, cron types.Cron) string {

	marker := "# konfig:" + cron.Name

	kept := []string{}
	skipNext := false
	for _, line := range strings.Split(current, "\n") {
		if skipNext {
			skipNext = false
			continue
		}
		if strings.TrimSpace(line) == marker {
			skipNext = true
			continue
		}
		kept = append(kept, line)
	}

	result := strings.TrimRight(strings.Join(kept, "\n"), "\n")

	if cron.Ensure == "absent" {
		if result == "" {
			return ""
		}
		return result + "\n"
	}

	block := marker + "\n" + cron.Schedule + " " + cron.Command
	if result == "" {
		return block + "\n"
	}
	return result + "\n" + block + "\n"
}

// readCrontab returns the current crontab for the user (or the agent's own when
// user is empty). A user with no crontab yet is ("", nil); anything else - a
// denied /var/spool/cron, an unreadable spool, no crontab binary - is an error,
// because the caller writes back what it reads and would otherwise install a
// crontab holding only konfig's entry.
func readCrontab(username string) (string, error) {

	ctx, cancel := probeContext()
	defer cancel()

	var stdout, stderr bytes.Buffer
	command := exec.CommandContext(ctx, "crontab", crontabArgs(username, "-l")...)
	command.WaitDelay = 5 * time.Second
	// The same environment and process group every other exec gets. These three
	// sites build their commands by hand because they wire stdin or read the two
	// streams separately, and in doing so they missed both - which matters most
	// for the environment: interpretCrontabList below distinguishes "no crontab
	// for user" from a real failure by matching English in stderr, so an
	// inherited non-C locale made a working command read as a broken one.
	command.Env = execEnvironment()
	killWholeGroup(command)
	command.Stdout = &stdout
	command.Stderr = &stderr

	// Run first, then read the buffers. This used to be
	// `interpretCrontabList(stdout.String(), stderr.String(), command.Run())`,
	// and Go evaluates call operands left to right - so both buffers were read
	// before Run filled them. readCrontab therefore always answered ("", nil):
	// every user looked like a user with no crontab, and since the caller
	// writes back what it reads, `ensure: present` installed a crontab holding
	// only konfig's entry and deleted whatever the user had. It was also never
	// idempotent, because `updated != current` on every pass, so the resource
	// reported changed for ever and rewrote the spool each converge.
	// `ensure: absent` was the mirror: reconciling from "" is a no-op, so a
	// declared removal never happened.
	err := command.Run()

	return interpretCrontabList(stdout.String(), stderr.String(), err)
}

// interpretCrontabList separates "this user has no crontab" from a genuine
// failure. Every widely deployed cron (vixie, cronie, busybox, macOS) exits
// non-zero in both cases, so the exit status alone cannot tell them apart; the
// "no crontab for <user>" message on stderr is the only signal. Split out from
// readCrontab so it is testable without a spool.
func interpretCrontabList(stdout, stderr string, err error) (string, error) {

	if err == nil {
		return stdout, nil
	}

	if strings.Contains(strings.ToLower(stderr), "no crontab") {
		return "", nil
	}

	message := strings.TrimSpace(stderr)
	if message == "" {
		message = err.Error()
	}
	return "", fmt.Errorf("reading the current crontab: %s", message)
}

// writeCrontab installs the given content as the user's crontab, removing it
// entirely when the content is empty.
//
// crontab -r fails when there is no crontab; that is already the goal.
func writeCrontab(username, content string) error {

	if content == "" {
		ctx, cancel := probeContext()
		defer cancel()
		remove := exec.CommandContext(ctx, "crontab", crontabArgs(username, "-r")...)
		remove.WaitDelay = 5 * time.Second
		remove.Env = execEnvironment()
		killWholeGroup(remove)
		// A removal that fails because there was nothing to remove is the normal
		// case, which is why the error is discarded - but the process still needs
		// its deadline and its group.
		_ = remove.Run()
		return nil
	}

	ctx, cancel := commandContext()
	defer cancel()

	command := exec.CommandContext(ctx, "crontab", crontabArgs(username, "-")...)
	command.WaitDelay = 10 * time.Second
	command.Env = execEnvironment()
	killWholeGroup(command)
	command.Stdin = strings.NewReader(content)
	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("crontab: %v: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

// crontabArgs prefixes -u <user> when a user is named.
func crontabArgs(username string, rest ...string) []string {

	if username == "" {
		return rest
	}
	return append([]string{"-u", username}, rest...)
}
