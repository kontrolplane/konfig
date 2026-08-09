// Package sshexec runs commands on inventory hosts over SSH, the transport for
// konfig's agentless mode. It authenticates with a single controlplane identity
// (a private key) and verifies host keys against a known_hosts file: both must
// be configured, so an unconfigured controlplane never connects insecurely.
package sshexec

import (
	"fmt"
	"os"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

// dialTimeout bounds a connection attempt so an unreachable host fails the task
// rather than hanging the fan-out.
const dialTimeout = 10 * time.Second

// Config is the controlplane's SSH identity: the private key it authenticates
// with and the known_hosts file it verifies host keys against.
type Config struct {
	PrivateKeyPath string
	KnownHostsPath string
}

// Enabled reports whether SSH execution is configured. When it is not, SSH
// hosts are simply not dispatched to (the controlplane runs fine without it).
func (c Config) Enabled() bool {
	return c.PrivateKeyPath != "" && c.KnownHostsPath != ""
}

// Run connects to the host and runs command, returning its combined output. A
// non-zero exit or any connection failure is returned as an error (with the
// output preserved), which the caller records as a failed task.
func Run(config Config, host types.SSHHost, command string) (string, error) {

	if !config.Enabled() {
		return "", fmt.Errorf("ssh not configured (set KONFIG_SSH_KEY and KONFIG_SSH_KNOWN_HOSTS)")
	}

	keyBytes, err := os.ReadFile(config.PrivateKeyPath)
	if err != nil {
		return "", fmt.Errorf("reading ssh key: %w", err)
	}
	signer, err := ssh.ParsePrivateKey(keyBytes)
	if err != nil {
		return "", fmt.Errorf("parsing ssh key: %w", err)
	}

	hostKeyCallback, err := knownhosts.New(config.KnownHostsPath)
	if err != nil {
		return "", fmt.Errorf("reading known_hosts: %w", err)
	}

	clientConfig := &ssh.ClientConfig{
		User:            host.User,
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(signer)},
		HostKeyCallback: hostKeyCallback,
		Timeout:         dialTimeout,
	}

	address := fmt.Sprintf("%s:%d", host.Address, host.Port)
	client, err := ssh.Dial("tcp", address, clientConfig)
	if err != nil {
		return "", fmt.Errorf("connecting to %s: %w", address, err)
	}
	defer client.Close()

	session, err := client.NewSession()
	if err != nil {
		return "", fmt.Errorf("opening ssh session: %w", err)
	}
	defer session.Close()

	output, err := session.CombinedOutput(command)
	return string(output), err
}
