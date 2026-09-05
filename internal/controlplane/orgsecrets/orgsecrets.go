// Package orgsecrets opens an organisation's secrets at render time, and keeps
// them out of what comes back.
//
// Three things a value can be, and all three resolve here: a sealed ENC[...] box
// opened with the organisation's keypair, and the env:// and file:// references
// that reach a secret manager the deployment already runs (see scheme.go for
// what those are allowed to touch, and why they are closed by default).
//
// Two rules shape the whole package.
//
// It fails closed. A marker that will not open is left exactly as it is - never
// a wrong secret, never an empty one - so the host converges with `ENC[...]` in
// place of the value and an operator sees a literal marker rather than silence.
// The failure is audited, because "the secret did not open" was previously
// visible only in a log line.
//
// And what it reveals, it remembers. An agent echoes its state back in task
// reports, diffs and command output, so every plaintext handed to an agent is
// tracked per agent and scrubbed out of anything that returns from it before it
// reaches the database or the event stream. That is the reason this is a type
// with state rather than a few functions: the reveal and the scrub are two ends
// of one responsibility, and splitting them is how a secret ends up in a log.
package orgsecrets

import (
	"database/sql"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Resolver opens secrets for an organisation and tracks what it opened.
//
// The zero value is usable and means "secrets disabled": no keypair, so a sealed
// value stays sealed, while env:// and file:// still resolve. That is deliberate
// rather than incidental - it is what a controlplane assembled without a
// database does, and making it a valid state is what keeps a forgotten
// constructor from being a nil dereference on the dispatch path.
type Resolver struct {
	db    *sql.DB
	audit audit.Recorder

	// masterKey (KONFIG_MASTER_KEY, base64 32 bytes) encrypts each org's sealing
	// private key at rest. When nil, sealed values are dispatched as-is and never
	// open: secrets are off.
	masterKey []byte

	// dispatched holds, per agent, every spelling of the secrets last revealed to
	// it, so that agent's task reports can be scrubbed of them. Expanded once at
	// reveal time rather than on every scrub: a report is scrubbed on every task
	// an agent returns, and the expansion depends only on the secret.
	mu         sync.Mutex
	dispatched map[string]*redactor
}

// New returns a Resolver. A nil masterKey means secrets are disabled, which is a
// supported deployment: ENC[...] values ride through untouched.
func New(db *sql.DB, recorder audit.Recorder, masterKey []byte) Resolver {
	return Resolver{
		db:        db,
		audit:     recorder,
		masterKey: masterKey,
	}
}

// Enabled reports whether sealed values can be opened at all.
func (r *Resolver) Enabled() bool { return r.masterKey != nil }

// IsMarker reports whether a value carries a secret to resolve at render time
// rather than a literal: a sealed box or an external reference.
func IsMarker(value string) bool {
	return secrets.IsSealed(value) ||
		strings.HasPrefix(value, "env://") ||
		strings.HasPrefix(value, "file://")
}

// PublicKey returns the organisation's public sealing key, creating the keypair
// on first use. It is what `konfig seal` encrypts to.
func (r *Resolver) PublicKey(organisationId uuid.UUID) ([]byte, error) {
	return queries.EnsureOrgKeypair(r.db, organisationId, r.masterKey)
}

// Reveal resolves every secret marker in merged, in place.
//
// A marker that cannot be resolved is left as-is and the failure audited, so a
// misconfiguration reaches a host as a visible literal rather than as an empty
// value. Successful reveals are deliberately not recorded: they happen on every
// drift converge for every agent holding a secret, so an entry each would bury
// the failures, and the request that caused the dispatch is already audited as
// agent.apply, agent.converge or run.command.
// The key name and the reason are recorded; the marker itself is not, since a
// file:// path is a filesystem layout and an env:// name is a hint.
func (r *Resolver) Reveal(agent *types.Agent, merged map[string]string) {

	var public, private []byte
	if r.masterKey != nil {
		var err error
		public, private, err = queries.OrgPrivateKey(r.db, agent.OrganisationId, r.masterKey)
		if err != nil {
			slog.Error("cannot load org key to open sealed values for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		}
	}

	plaintexts := []string{}
	for key, item := range merged {

		plaintext, err := r.open(item, public, private)
		if err == errNotASecret {
			continue
		}

		if err != nil {
			slog.Error("resolving secret value failed", slog.String("value_key", key), slog.String("agent_id", agent.Id), slog.Any("error", err))
			r.audit.Record(queries.RecordAuditParams{
				OrganisationId: agent.OrganisationId,
				ActorKind:      types.ActorSystem,
				ActorLabel:     "state dispatch",
				Action:         types.AuditSecretsReveal,
				Target:         agent.Id,
				Detail:         map[string]interface{}{"value_key": key, "error": err.Error()},
				Outcome:        types.AuditFailure,
			})
			continue
		}

		merged[key] = plaintext
		plaintexts = append(plaintexts, plaintext)
	}

	r.remember(agent.Id, plaintexts)
}

// errNotASecret marks a value that is a literal, so Reveal leaves it alone. A
// sentinel rather than a bool return because every other outcome here is an
// error and mixing the two reads worse.
var errNotASecret = fmt.Errorf("not a secret")

// open resolves one value, or returns errNotASecret when it is a literal.
// Environment lookups are allow-listed: the config repo choosing which of the
// controlplane's own variables to read is exfiltration, not integration.
func (r *Resolver) open(item string, public, private []byte) (string, error) {

	switch {
	case secrets.IsSealed(item):
		if private == nil {
			return "", fmt.Errorf("secrets are not enabled (set KONFIG_MASTER_KEY)")
		}
		return secrets.Open(public, private, item)

	case strings.HasPrefix(item, "env://"):
		name := strings.TrimPrefix(item, "env://")
		if err := envValueAllowed(name, secretEnvAllowList()); err != nil {
			return "", err
		}
		value, ok := os.LookupEnv(name)
		if !ok {
			return "", fmt.Errorf("environment variable %q is not set", name)
		}
		return value, nil

	case strings.HasPrefix(item, "file://"):
		path, err := fileValuePath(strings.TrimPrefix(item, "file://"), secretFileRoot())
		if err != nil {
			return "", err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		return strings.TrimRight(string(raw), "\n"), nil

	default:
		return "", errNotASecret
	}
}

// remember records the plaintexts last revealed to an agent so a later task
// report from it can be scrubbed. Each reveal replaces the set, so a secret
// removed from an agent's state stops being tracked.
func (r *Resolver) remember(agentId string, plaintexts []string) {

	r.mu.Lock()
	defer r.mu.Unlock()

	if len(plaintexts) == 0 {
		delete(r.dispatched, agentId)
		return
	}
	if r.dispatched == nil {
		r.dispatched = map[string]*redactor{}
	}
	r.dispatched[agentId] = newRedactor(plaintexts)
}

// Scrub replaces any known secret for an agent with a redaction marker, before
// its output is stored, so a secret an agent echoes back (a failed command, a
// diff, a converge report) never lands in the database or the events log.
//
// It matches more than the literal plaintext. A report is encoded to JSON and
// then scrubbed as text, so a secret containing a quote arrived escaped and did
// not match itself; a command that pipes a value through `base64` returns
// something the plaintext cannot be found in; a tool that wraps its output puts
// a newline through the middle of a token. See redact.go for what is covered and
// for the honest statement of what is not.
func (r *Resolver) Scrub(agentId, text string) string {

	r.mu.Lock()
	redactions := r.dispatched[agentId]
	r.mu.Unlock()

	return redactions.scrub(text)
}
