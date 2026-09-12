// Package sshexec runs commands on inventory hosts over SSH, the transport for
// konfig's agentless mode. It authenticates with a single controlplane identity
// (a private key) and verifies host keys against a known_hosts file: both must
// be configured, so an unconfigured controlplane never connects insecurely.
package sshexec

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/panics"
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

// Client is a live connection to one host, so a converge can push the applier
// and the state and run it over a single dial rather than three.
type Client struct {
	client *ssh.Client
}

// The parsed identity, cached across dials.
//
// Dial used to read and parse the private key and read the whole known_hosts
// file on every connection. The drift sweep dials every inventory host every
// interval, so that is one key parse and one known_hosts read per host per
// sweep, all producing the same two objects - and an RSA or ed25519 parse is not
// free.
//
// Keyed on the paths and revalidated against their modification times, because
// both files legitimately change under a running controlplane: known_hosts gains
// an entry whenever a host is added, and rotating the controlplane's key is
// meant to take effect without a restart. An mtime that has moved invalidates
// the entry and the next dial reparses.
type identity struct {
	signer      ssh.Signer
	hostKeys    ssh.HostKeyCallback
	keyModified time.Time
	hostsChange time.Time
}

var (
	identityMutex sync.Mutex
	identities    = map[Config]identity{}
)

func (c Config) identity() (ssh.Signer, ssh.HostKeyCallback, error) {

	keyInfo, err := os.Stat(c.PrivateKeyPath)
	if err != nil {
		return nil, nil, fmt.Errorf("reading ssh key: %w", err)
	}
	hostsInfo, err := os.Stat(c.KnownHostsPath)
	if err != nil {
		return nil, nil, fmt.Errorf("reading known_hosts: %w", err)
	}

	identityMutex.Lock()
	defer identityMutex.Unlock()

	cached, ok := identities[c]
	if ok && cached.keyModified.Equal(keyInfo.ModTime()) && cached.hostsChange.Equal(hostsInfo.ModTime()) {
		return cached.signer, cached.hostKeys, nil
	}

	keyBytes, err := os.ReadFile(c.PrivateKeyPath)
	if err != nil {
		return nil, nil, fmt.Errorf("reading ssh key: %w", err)
	}
	signer, err := ssh.ParsePrivateKey(keyBytes)
	if err != nil {
		return nil, nil, fmt.Errorf("parsing ssh key: %w", err)
	}

	hostKeyCallback, err := knownhosts.New(c.KnownHostsPath)
	if err != nil {
		return nil, nil, fmt.Errorf("reading known_hosts: %w", err)
	}

	identities[c] = identity{
		signer:      signer,
		hostKeys:    hostKeyCallback,
		keyModified: keyInfo.ModTime(),
		hostsChange: hostsInfo.ModTime(),
	}
	return signer, hostKeyCallback, nil
}

// Dial opens a verified connection to the host with the controlplane identity.
func Dial(config Config, host types.SSHHost) (*Client, error) {

	if !config.Enabled() {
		return nil, fmt.Errorf("ssh not configured (set KONFIG_SSH_KEY and KONFIG_SSH_KNOWN_HOSTS)")
	}

	signer, hostKeyCallback, err := config.identity()
	if err != nil {
		return nil, err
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
		return nil, fmt.Errorf("connecting to %s: %w", address, err)
	}
	return &Client{client: client}, nil
}

func (c *Client) Close() error { return c.client.Close() }

// runTimeout bounds a remote command. dialTimeout only covers reaching the host:
// once a session is open, an ssh.Session has no deadline of its own, so a remote
// command that never returns (a prompt nobody answers, a hung package manager)
// held the converge, and with it the controlplane goroutine driving it, for as
// long as the process lived.
const runTimeout = 15 * time.Minute

// Run runs command and returns its combined output. A non-zero exit is an error
// with the output preserved.
func (c *Client) Run(command string) (string, error) {
	return c.run(command, nil)
}

// run is Run with optional stdin, under the session deadline. x/crypto/ssh takes
// no context, so the wait is what gets bounded: closing the session on timeout is
// what unblocks CombinedOutput, and the goroutine ends with it.
//
// Buffered, so the goroutine is never left blocked on a send after a
// timeout.
func (c *Client) run(command string, stdin io.Reader) (string, error) {

	session, err := c.client.NewSession()
	if err != nil {
		return "", fmt.Errorf("opening ssh session: %w", err)
	}
	defer session.Close()

	if stdin != nil {
		session.Stdin = stdin
	}

	type outcome struct {
		output []byte
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		defer panics.Guard("ssh remote command")
		output, err := session.CombinedOutput(command)
		done <- outcome{output, err}
	}()

	// A timer rather than time.After. time.After's timer is not collectable until
	// it fires, so every command that returned promptly - which is nearly all of
	// them - left a live fifteen-minute timer behind. On the drift sweep that is
	// one per host per interval, all of them holding their channel until long
	// after anybody could read it.
	deadline := time.NewTimer(runTimeout)
	defer deadline.Stop()

	select {
	case result := <-done:
		return string(result.output), result.err
	case <-deadline.C:
		session.Close()
		return "", fmt.Errorf("remote command timed out after %s", runTimeout)
	}
}

// PushFile writes content to remotePath with the given chmod mode (octal, e.g.
// "0755"). It streams to a temp path and moves it into place, so a half-written
// file never runs, and quotes the path with single quotes (paths are
// controlplane-controlled, not user input).
func (c *Client) PushFile(remotePath string, content []byte, mode string) error {
	command := fmt.Sprintf(`tmp="$(mktemp)" && cat > "$tmp" && chmod %s "$tmp" && mv "$tmp" '%s'`, mode, remotePath)
	if output, err := c.run(command, bytes.NewReader(content)); err != nil {
		return fmt.Errorf("writing %s: %w: %s", remotePath, err, output)
	}
	return nil
}

// Run connects to the host, runs command, and closes the connection. Kept for
// the ping/command path, which needs only one round trip.
func Run(config Config, host types.SSHHost, command string) (string, error) {
	client, err := Dial(config, host)
	if err != nil {
		return "", err
	}
	defer client.Close()
	return client.Run(command)
}
