package agent

import (
	"os"
	"strings"
	"sync"
)

// execEnvironment is the environment every command konfig runs on a host gets.
//
// Nothing used to set one, so a child inherited whatever the agent was started
// with, and that had four consequences worth naming.
//
// PATH was whatever the supervisor handed over: systemd's compiled-in default on
// a host, Docker's on a container, and an operator's interactive PATH under a
// one-shot `konfig-agent apply`. commandExists and detectPackageManager resolve
// against it, so *which package manager konfig detects* could differ by how the
// agent was started - the kind of difference that is invisible until one host in
// a fleet converges differently from the rest.
//
// Locale was not pinned, and two parsers key on English. interpretCrontabList
// tells "no crontab for user" apart from a real failure by matching on the
// message text, and the patch-posture counters read package-manager output; under
// a non-C LANG both read the wrong answer from a command that worked.
//
// git got no GIT_TERMINAL_PROMPT=0, so a `git` resource pointed at a private
// repository with no credentials sat waiting on a prompt nobody would ever answer
// until the fifteen-minute command deadline killed it - the exact hang the
// deadline exists to bound, arrived at the slowest possible way. Likewise apt
// without DEBIAN_FRONTEND=noninteractive stalls on a conffile question.
//
// And every operator-authored `command` resource and facts.d script inherited the
// agent's own environment, which holds AGENT_TOKEN and NATS_URL - the credential
// that joins the fleet, shipped 0600 precisely because it is one. A command
// resource that prints its environment, or a fact script that is careless with
// one, published it.
//
// Built once: it is derived from the process environment, which does not change
// under a running agent.
var execEnvironment = sync.OnceValue(buildExecEnvironment)

// konfigSecretEnv are the variables a child must not inherit. They are the
// agent's own credentials, and nothing konfig runs on a host has any business
// reading them.
var konfigSecretEnv = []string{
	"AGENT_TOKEN",
	"NATS_URL",
	"KONFIG_MASTER_KEY",
	"JWT_SIGNING_TOKEN",
}

// execPath is the PATH konfig resolves against, unless the operator set one.
//
// The system directories, in the order a login shell would search them. sbin is
// included because the agent runs as root and half of what it drives - useradd,
// groupadd, sysctl, mount, systemctl on some distributions - lives there.
const execPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

func buildExecEnvironment() []string {

	dropped := map[string]bool{}
	for _, name := range konfigSecretEnv {
		dropped[name] = true
	}

	// An operator's PATH wins, if they set one: they may have put a package
	// manager or a helper somewhere konfig would not look, and overriding that
	// would be konfig deciding it knows the host better than they do.
	path := execPath
	environment := []string{}

	for _, entry := range os.Environ() {
		name, value, found := strings.Cut(entry, "=")
		if !found || dropped[name] {
			continue
		}
		switch name {
		case "PATH":
			if strings.TrimSpace(value) != "" {
				path = value
			}
			continue
		// Set below, so an inherited one does not end up duplicated.
		case "LC_ALL", "LANG", "GIT_TERMINAL_PROMPT", "GIT_ASKPASS", "DEBIAN_FRONTEND":
			continue
		}
		environment = append(environment, entry)
	}

	return append(environment,
		"PATH="+path,
		// C rather than C.UTF-8: the point is that command output is in the
		// language the parsers were written against, and C is the one every host
		// has.
		"LC_ALL=C",
		"LANG=C",
		// Fail rather than wait for a human who is not there.
		"GIT_TERMINAL_PROMPT=0",
		"GIT_ASKPASS=",
		"DEBIAN_FRONTEND=noninteractive",
	)
}
