package main

import (
	"fmt"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyCronResource converges a single managed crontab entry. konfig owns the
// entry by tagging it with a marker comment, so it can be added, updated, or
// removed without disturbing the rest of the crontab.
func applyCronResource(cron types.Cron, test bool) (bool, string, error) {

	if cron.Name == "" {
		return false, "", fmt.Errorf("cron resource is missing a name")
	}

	current := readCrontab(cron.User)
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
// user is empty); a missing crontab yields the empty string.
func readCrontab(username string) string {

	output, err := exec.Command("crontab", crontabArgs(username, "-l")...).Output()
	if err != nil {
		return ""
	}
	return string(output)
}

// writeCrontab installs the given content as the user's crontab, removing it
// entirely when the content is empty.
func writeCrontab(username, content string) error {

	if content == "" {
		// crontab -r fails when there is no crontab; that is already the goal.
		_ = exec.Command("crontab", crontabArgs(username, "-r")...).Run()
		return nil
	}

	command := exec.Command("crontab", crontabArgs(username, "-")...)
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
