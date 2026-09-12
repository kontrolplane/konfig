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
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"log/slog"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Resolver opens secrets for an organisation and tracks what it opened.
//
// A Resolver built with no master key means "secrets disabled": no keypair, so a
// sealed value stays sealed, while env:// and file:// still resolve. That is
// deliberate rather than incidental - it is what a controlplane assembled
// without a database does, and making it a valid state is what keeps a forgotten
// constructor from being a nil dereference on the dispatch path.
//
// It used to be the zero *value* that carried that contract, until the caches
// below made this type one that must not be copied. New builds the disabled
// state by being given no master key, and the controlplane keeps one of those
// for the paths that have no database behind them.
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

	// keys caches each organisation's opened sealing keypair.
	//
	// Reveal runs once per agent per dispatch, and every one of those calls read
	// the organisation's keypair from the database and unwrapped the private key
	// with the master key - a thousand identical reads and a thousand identical
	// unwraps per drift sweep, for one answer that does not change. The TTL is
	// short because this holds an opened private key in memory: long enough to
	// flatten a sweep, short enough that it is not a permanent copy.
	keysMu sync.Mutex
	keys   map[uuid.UUID]openedKey

	// redactors caches compiled redactors by the set of secrets they cover.
	//
	// Building one compiles a whitespace-tolerant pattern per secret, and every
	// agent in an organisation is almost always revealed the same secrets - so a
	// fleet of a thousand agents with three secrets compiled three thousand
	// identical regexps per sweep. Keyed by a digest of the plaintexts rather
	// than by agent, which is what makes them shared.
	redactors map[string]*redactor
}

// openedKey is one organisation's keypair, with the moment it was opened.
type openedKey struct {
	public  []byte
	private []byte
	opened  time.Time
}

// orgKeyTTL bounds how long an opened private key is kept. A drift sweep is the
// thing being flattened and it is over in seconds.
const orgKeyTTL = 30 * time.Second

// organisationKey returns the organisation's opened keypair, reading it at most
// once per TTL.
func (r *Resolver) organisationKey(ctx context.Context, organisationId uuid.UUID) ([]byte, []byte, error) {

	r.keysMu.Lock()
	defer r.keysMu.Unlock()

	if cached, ok := r.keys[organisationId]; ok && time.Since(cached.opened) < orgKeyTTL {
		return cached.public, cached.private, nil
	}

	public, private, err := queries.OrgPrivateKey(ctx, r.db, organisationId, r.masterKey)
	if err != nil {
		return nil, nil, err
	}

	if r.keys == nil {
		r.keys = map[uuid.UUID]openedKey{}
	}
	r.keys[organisationId] = openedKey{public: public, private: private, opened: time.Now()}
	return public, private, nil
}

// New returns a Resolver. A nil masterKey means secrets are disabled, which is a
// supported deployment: ENC[...] values ride through untouched.
//
// A pointer, because a Resolver owns three mutexes and the caches behind them.
// Returning it by value was safe only as long as nobody ever assigned the result
// twice - go vet's copylocks check exempts a function call's result, so it would
// not have caught the copy that broke it. The type is not copyable; the
// constructor should not hand out something that looks like it is.
func New(db *sql.DB, recorder audit.Recorder, masterKey []byte) *Resolver {
	return &Resolver{
		db:        db,
		audit:     recorder,
		masterKey: masterKey,
	}
}

// Enabled reports whether sealed values can be opened at all.
func (r *Resolver) Enabled() bool { return r != nil && r.masterKey != nil }

// IsMarker reports whether a value carries a secret to resolve at render time
// rather than a literal: a sealed box or an external reference.
func IsMarker(value string) bool {
	return secrets.IsSealed(value) ||
		strings.HasPrefix(value, "env://") ||
		strings.HasPrefix(value, "file://")
}

// PublicKey returns the organisation's public sealing key, creating the keypair
// on first use. It is what `konfig seal` encrypts to.
func (r *Resolver) PublicKey(ctx context.Context, organisationId uuid.UUID) ([]byte, error) {
	return queries.EnsureOrgKeypair(ctx, r.db, organisationId, r.masterKey)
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
func (r *Resolver) Reveal(ctx context.Context, agent *types.Agent, merged map[string]string) {

	var public, private []byte
	if r.masterKey != nil {
		var err error
		public, private, err = r.organisationKey(ctx, agent.OrganisationId)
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
			r.audit.Record(ctx, queries.RecordAuditParams{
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

	// Shared across agents revealed the same secrets, which is nearly all of
	// them: the redactor depends only on the plaintexts, so building one per
	// agent compiled the same patterns once per host in the fleet. The digest is
	// over a sorted copy so two agents whose secrets arrived in a different order
	// still share one.
	sorted := make([]string, len(plaintexts))
	copy(sorted, plaintexts)
	sort.Strings(sorted)

	digest := sha256.New()
	for _, plaintext := range sorted {
		digest.Write([]byte(plaintext))
		// A separator, so ["ab","c"] and ["a","bc"] are different sets.
		digest.Write([]byte{0})
	}
	key := string(digest.Sum(nil))

	if r.redactors == nil {
		r.redactors = map[string]*redactor{}
	}
	shared, ok := r.redactors[key]
	if !ok {
		shared = newRedactor(plaintexts)
		r.redactors[key] = shared
	}
	r.dispatched[agentId] = shared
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
