package agent

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"log/slog"
	mathrand "math/rand"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The agent's own identity.
//
// An agent used to authenticate with the organisation's enrolment token on every
// heartbeat, which made that one token the credential for the whole fleet:
// anyone holding it could claim any agent id and be sent that host's rendered
// state. The agent now generates a keypair on first boot, enrols **once** with
// the org token, and is issued a credential of its own to use from then on.
//
// The keypair is the durable identity and the credential is the rotatable one.
// That split is what lets a controlplane re-issue a credential to a host that
// lost it - same key, same host - while refusing a different host that turns up
// claiming the same id.

// stateDirEnv overrides where the agent keeps its identity.
const stateDirEnv = "KONFIG_STATE_DIR"

// defaultStateDir is where an installed agent keeps its identity; install.sh
// already writes the unit's environment file into /etc/konfig.
const defaultStateDir = "/etc/konfig"

// identity is what the agent holds about itself between restarts.
type identity struct {
	// privateKey never leaves the host. Its public half is what the controlplane
	// records and what proves, on a later enrolment, that this is the same agent.
	privateKey ed25519.PrivateKey
	publicKey  string
	// credential is issued by the controlplane and presented on every message.
	// Empty until enrolment succeeds, in which case the agent falls back to its
	// configured token, exactly as it behaved before identity existed.
	//
	// Guarded because enrolment retries in the background: it is written by that
	// loop and read by every publish the agent makes.
	mu         sync.RWMutex
	credential string
	dir        string
}

// stateDir resolves where the identity lives, preferring an explicit override,
// then /etc/konfig when it is writable (an installed agent runs as root), then
// the user config dir, so a development agent needs no privileges.
func stateDir() string {

	if dir := strings.TrimSpace(os.Getenv(stateDirEnv)); dir != "" {
		return dir
	}

	if err := os.MkdirAll(defaultStateDir, 0o700); err == nil {
		if writable, err := os.CreateTemp(defaultStateDir, ".probe"); err == nil {
			writable.Close()
			os.Remove(writable.Name())
			return defaultStateDir
		}
	}

	if config, err := os.UserConfigDir(); err == nil {
		return filepath.Join(config, "konfig")
	}
	return ".konfig"
}

// loadIdentity reads the agent's identity, generating the keypair on first boot.
// A key that cannot be persisted is still used for this process: an agent that
// cannot write to disk should keep converging on the token it was given rather
// than refuse to start.
func loadIdentity() *identity {

	dir := stateDir()
	self := &identity{dir: dir}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		slog.Warn("cannot create the agent state directory; identity will not persist",
			slog.String("dir", dir), slog.Any("error", err))
	}

	keyPath := filepath.Join(dir, "agent.key")
	raw, err := os.ReadFile(keyPath)
	switch {
	case err == nil:
		decoded, decodeErr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
		if decodeErr != nil || len(decoded) != ed25519.PrivateKeySize {
			slog.Warn("agent key is unreadable; generating a new one", slog.String("path", keyPath))
			self.generate(keyPath)
		} else {
			self.privateKey = ed25519.PrivateKey(decoded)
		}
	case errors.Is(err, os.ErrNotExist):
		self.generate(keyPath)
	default:
		slog.Warn("cannot read the agent key; generating a new one", slog.Any("error", err))
		self.generate(keyPath)
	}

	if self.privateKey != nil {
		public := self.privateKey.Public().(ed25519.PublicKey)
		self.publicKey = base64.StdEncoding.EncodeToString(public)
	}

	if credential, err := os.ReadFile(filepath.Join(dir, "agent.credential")); err == nil {
		self.credential = strings.TrimSpace(string(credential))
	}

	return self
}

// generate makes a new keypair and writes the private half 0600.
//
// 0600: the key is this host's identity, and a readable one is an identity
// any local user can take.
func (i *identity) generate(path string) {

	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		slog.Error("generating an agent keypair failed", slog.Any("error", err))
		return
	}
	i.privateKey = private

	encoded := base64.StdEncoding.EncodeToString(private)
	if err := os.WriteFile(path, []byte(encoded+"\n"), 0o600); err != nil {
		slog.Warn("cannot persist the agent key; it will change on restart",
			slog.String("path", path), slog.Any("error", err))
	}
}

// saveCredential persists an issued credential, 0600.
func (i *identity) saveCredential(credential string) {
	i.mu.Lock()
	i.credential = credential
	i.mu.Unlock()

	path := filepath.Join(i.dir, "agent.credential")
	if err := os.WriteFile(path, []byte(credential+"\n"), 0o600); err != nil {
		slog.Warn("cannot persist the agent credential; it will re-enrol on restart",
			slog.String("path", path), slog.Any("error", err))
	}
}

// enrol exchanges the organisation's token for a credential of this agent's own.
//
// Failure is never fatal. A controlplane too old to answer, one running without
// a database, or a network that drops the request all leave the agent using the
// token it was configured with, which is what it did before identity existed: a
// fleet that stops converging because enrolment did not answer would be a far
// worse failure than the one this closes.
//
// Worth a warning rather than a debug line: the interesting case is an id
// already enrolled to a different key, which means either a duplicate
// hostname or something claiming this agent's identity.
// The boolean is "stop asking", not "succeeded".
//
// The outcomes are genuinely different and retrying treats them differently. A
// transport failure is the controlplane not being there yet and is worth
// retrying; a pending enrolment is waiting on a human and becomes a credential
// the moment they act, so it is worth retrying too. A refusal depends on which
// refusal it is, which the reply now says: "this id is already enrolled with a
// different key" is the controlplane telling an operator to revoke something,
// and retrying it forever is a warning every couple of minutes for the life of
// the process about a condition no amount of asking will change.
//
// Every other refusal is transient and must be retried. Treating them all as
// terminal is what left a whole fleet running on the organisation's shared token
// for sixteen hours: the controlplane's enrolment token is not bound to an
// organisation until somebody signs in, so an agent that starts first is refused
// with "token not recognised" - a race that resolves itself minutes later, which
// the agent had already stopped asking about.
func (i *identity) enrol(bus *messagebus.MessageBus, agentId, name, token string) bool {

	if i.enrolled() || i.publicKey == "" || token == "" {
		return true
	}

	reply, err := bus.RequestEnrolment(&types.EnrolRequest{
		AgentId:   agentId,
		Name:      name,
		Token:     token,
		PublicKey: i.publicKey,
	}, 10*time.Second)
	if err != nil {
		slog.Info("enrolment unavailable; continuing with the configured token",
			slog.Any("error", err))
		return false
	}

	return i.decide(reply)
}

// decide records an enrolment reply and reports whether to stop asking. A nil
// reply is a request that did not get through.
func (i *identity) decide(reply *types.EnrolReply) bool {

	if reply == nil {
		return false
	}

	switch {
	case reply.Error != "" && reply.Terminal:
		slog.Warn("enrolment refused and cannot succeed on a retry; continuing with the configured token until this is resolved",
			slog.String("reason", reply.Error))
		return true
	case reply.Error != "":
		slog.Warn("enrolment refused; retrying, and continuing with the configured token meanwhile",
			slog.String("reason", reply.Error))
		return false
	case reply.Status == types.EnrolmentPending:
		slog.Info("enrolment recorded and awaiting approval; continuing with the configured token")
		return false
	case reply.Credential != "":
		i.saveCredential(reply.Credential)
		slog.Info("enrolled: using a per-agent credential from now on")
		return true
	}

	return false
}

// token is what the agent presents on every message: its own credential once it
// has one, and the configured organisation token until then.
func (i *identity) token(configured string) string {
	i.mu.RLock()
	defer i.mu.RUnlock()

	if i.credential != "" {
		return i.credential
	}
	return configured
}

// tokenSource returns a function that reads the current token every time it is
// called.
//
// The token used to be read once at startup and copied into the file source, the
// beacon manager and the agent, which meant an enrolment that succeeded later
// changed nothing: the process went on presenting the organisation's token for
// its whole life. A live read is what makes the retry below worth having.
func (i *identity) tokenSource(configured string) func() string {
	return func() string { return i.token(configured) }
}

// enrolled reports whether this agent has a credential of its own.
func (i *identity) enrolled() bool {
	i.mu.RLock()
	defer i.mu.RUnlock()
	return i.credential != ""
}

// keepEnrolling retries enrolment until it succeeds.
//
// One attempt was all it got, and the trigger for that attempt failing is
// ordinary: NATS is up - so the connection succeeded - while the controlplane is
// still starting or its database is not ready yet, which is exactly what happens
// when compose or a fleet deploy brings both up together. The agent then used
// the organisation's enrolment token for the rest of the process's life, which
// means the property the whole identity design exists for - that the org token
// stops being a way to speak as any host in the fleet - quietly did not hold,
// announced by nothing louder than an Info line.
//
// Backoff with jitter, because the failure this recovers from is usually a
// controlplane that a whole fleet is waiting on at once.
func (i *identity) keepEnrolling(bus *messagebus.MessageBus, agentId, name, token string, stop <-chan struct{}) {

	if i.publicKey == "" || token == "" {
		return
	}

	wait := enrolRetryMinimum
	for {
		select {
		case <-stop:
			return
		case <-time.After(enrolRetryDelay(wait)):
		}

		if i.enrol(bus, agentId, name, token) {
			return
		}

		if wait *= 2; wait > enrolRetryMaximum {
			wait = enrolRetryMaximum
		}
	}
}

// enrolRetryDelay spreads a retry across a fraction of its own wait rather than
// a fixed window.
//
// The jitter used to be a flat three seconds, which at the two-minute ceiling
// spread a whole fleet across 2.5% of the interval - so the herd this recovers
// from, a controlplane every agent is waiting on at once, came back as a herd.
// Proportional jitter keeps the early retries tight, where the point is to pick
// up a credential quickly, and widens them as the backoff grows, where the point
// is to stop hammering.
func enrolRetryDelay(wait time.Duration) time.Duration {
	spread := wait / enrolRetryJitterDivisor
	if spread <= 0 {
		return wait
	}
	return wait + time.Duration(mathrand.Int63n(int64(spread)))
}

// The retry schedule. The first retry is quick because the common failure is a
// controlplane that is seconds from being ready; the ceiling is low enough that
// an agent unenrolled through a long outage picks up its credential soon after
// the controlplane returns, rather than at the next restart.
//
// The loop no longer stops on a refusal unless the controlplane marks it
// terminal, so the ceiling is also the cadence at which a genuinely stuck fleet
// reports itself: one warning per agent every couple of minutes, which is the
// right volume for a condition that means the fleet is running on a shared
// token.
const (
	enrolRetryMinimum = 5 * time.Second
	enrolRetryMaximum = 2 * time.Minute
	// A quarter of the current wait: 1.25s of spread on the first retry, 30s at
	// the ceiling.
	enrolRetryJitterDivisor = 4
)
