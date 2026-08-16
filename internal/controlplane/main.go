package controlplane

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"text/template"
	"time"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/internal/controlplane/githubapp"
	"github.com/kontrolplane/konfig/internal/controlplane/gitsync"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/sshexec"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
)

const (
	defaultPort    = "8080"
	defaultNatsURL = "nats://localhost:4222"

	livenessCheckInterval = 10 * time.Second
	agentOfflineAfter     = 30 * time.Second

	// Default drift-check cadence; override with DRIFT_INTERVAL (seconds), 0 disables.
	driftCheckInterval = 5 * time.Minute

	taskTimeoutCheckInterval = 30 * time.Second
	taskTimeout              = 5 * time.Minute

	// note: fixed batch pacing; make per-request if a fleet needs tuning.
	batchPollInterval = 500 * time.Millisecond
	batchWaveTimeout  = 2 * time.Minute

	// jobStreamPollInterval is how often the SSE stream re-reads a job's tasks.
	// It bounds the first-result latency `konfig run` can show (quick pillar),
	// so it is short; the read is one indexed query per open stream per tick.
	// note: polling, not pub/sub; revisit if streams-per-controlplane grows.
	jobStreamPollInterval = 100 * time.Millisecond
	jobStreamMaxDuration  = taskTimeout + time.Minute
)

type Controlplane struct {
	storage    storage.Storage
	messageBus *messagebus.MessageBus

	// metrics accumulates request, agent, converge and sweep numbers as they
	// happen, so a /metrics scrape never walks a table.
	metrics *metrics

	// agentCount caches the fleet's status counts for a scrape or two: it is the
	// one number on /metrics that cannot be accumulated (an agent's status
	// changes without this process doing anything), so it is read and held
	// rather than recomputed per scrape.
	agentCountMu sync.Mutex
	agentCount   map[string]int
	agentCountAt time.Time

	// configCache holds the current drift sweep's per-organisation profiles and
	// values, or nil outside a sweep. Invalidated by any config write.
	cacheMu     sync.RWMutex
	configCache *configCache

	// cancelled marks batched jobs that should stop before their next wave.
	cancelMu  sync.RWMutex
	cancelled map[string]bool

	// events buffers fleet events on their way to the bus, so publishing never
	// runs on the ingest goroutine (see emitEvent).
	events chan *types.Event

	// agentToken, when non-empty, is the shared secret an agent must present in
	// its register and heartbeat messages before it is admitted to the fleet.
	agentToken string

	// authDB and authConfig are set only in postgres mode; when authDB is nil,
	// authentication is disabled and every route is served without a session.
	authDB     *sql.DB
	authConfig variables.ServerServiceConfiguration

	// reactorFired debounces converge/run reactor actions per reactor+agent, so a
	// misconfigured reactor (e.g. one that converges on a state result, which
	// itself produces a state result) cannot spin into a runaway loop.
	reactorMu    sync.Mutex
	reactorFired map[string]time.Time

	// lastDispatched remembers the last source-resolved desired state sent to
	// each agent, so a partial converge can diff against it and dispatch only the
	// changed requisite closure. Persisted to dispatched_state (postgres mode)
	// and reloaded on startup, so the diff survives a controlplane restart; in
	// memory mode it is in-memory only and a restart sends the full state once.
	dispatchMu     sync.Mutex
	lastDispatched map[string]types.DesiredState

	// planLocks serialises plans per organisation. A plan clones a repo from
	// somebody else's git host, and any org member can ask for one: without this
	// a CI job that plans on every push, or a refreshed browser tab, piles up
	// concurrent clones against a rate-limited forge. Read-only work, so the
	// lock is about the clone rather than about consistency.
	planLocks sync.Map

	// gitsync reconciles each organisation against its git source. Nil until
	// EnableAuthentication: config lives in a database, so there is nothing to
	// reconcile in memory mode.
	gitsync *gitsync.Syncer

	// convergeOnSync is held here only to build the Syncer with, since it is read
	// from the environment before EnableAuthentication runs.
	convergeOnSync bool

	// retentionDays, when > 0 (RETENTION_DAYS), prunes task/job/orchestration-run
	// history older than that many days on an hourly sweep. 0 keeps everything.
	retentionDays int

	// driftInterval is how often the drift check re-applies desired state to every
	// online agent (DRIFT_INTERVAL, seconds; default driftCheckInterval). 0 turns
	// the drift check off entirely, leaving converges to git sync, reactors, and
	// schedules: self-healing then only happens when one of those fires.
	driftInterval time.Duration

	// sshConfig is the controlplane's SSH identity for agentless hosts. When it
	// is unset, ssh_host inventory is not dispatched to.
	sshConfig sshexec.Config

	// applierBinaryPath (KONFIG_APPLIER_BINARY) is the agent binary the
	// controlplane copies to an ssh_host to converge it agentlessly. Empty
	// disables ssh converge (ping/command still work); the host must match the
	// binary's OS and architecture.
	applierBinaryPath string

	// masterKey (KONFIG_MASTER_KEY, base64 32 bytes) encrypts each org's sealing
	// private key at rest. When nil, secrets are disabled: ENC[...] values are
	// dispatched as-is and never open.
	masterKey []byte

	// dispatchedSecrets holds the plaintext secrets last revealed to each agent,
	// so their values can be scrubbed from that agent's task reports and logs.
	secretsMu         sync.Mutex
	dispatchedSecrets map[string][]string

	// githubApp is konfig's identity as a GitHub App: the credential that clones
	// an organisation's private config repo, and the two caches (installation
	// tokens, the install URL) that keep a sweep from re-minting them. Never nil;
	// an unconfigured app reports Configured() == false, which is what a
	// deployment cloning only public repos or local paths runs with.
	githubApp *githubapp.App
}

// dispatchMode selects how much of an agent's desired state a converge sends and
// how the agent treats it.
type dispatchMode int

const (
	// dispatchFull sends the whole state and has the agent check every resource.
	// Used where a converge must do real work now: the drift check, a reactor
	// firing, an explicit operator converge.
	dispatchFull dispatchMode = iota
	// dispatchFast sends the whole state but lets the agent skip the check pass
	// when it already converged this exact state clean. Used for reconnect /
	// heartbeat re-dispatches.
	dispatchFast
	// dispatchPartial sends only the resources that changed since the last
	// dispatch, plus their requisite closure. Used for config-change dispatches
	// (a manual apply, a profile converge).
	dispatchPartial
)

// NewControlplane creates a controlplane backed by the given storage and message bus.
func NewControlplane(store storage.Storage, messageBus *messagebus.MessageBus) *Controlplane {
	cp := &Controlplane{
		storage:        store,
		messageBus:     messageBus,
		events:         make(chan *types.Event, eventQueueSize),
		lastDispatched: map[string]types.DesiredState{},
		driftInterval:  driftCheckInterval,
		metrics:        newMetrics(),
		// Replaced by EnableAuthentication once the configuration is read; an
		// unconfigured app is the correct state for a controlplane that has none.
		githubApp: githubapp.New("", ""),
	}

	// The drain runs for the life of the process. With no bus (unit tests) there
	// is nothing to publish to, and emitEvent returns before it queues anything.
	if messageBus != nil {
		go cp.publishEvents()
	}

	return cp
}

// SetAgentToken sets the shared secret agents must present to be admitted. An
// empty token disables the check (development default).
func (cp *Controlplane) SetAgentToken(token string) {
	cp.agentToken = token
}

// auditor is the audit recorder for this controlplane's database. It is derived
// from authDB on each call rather than held as a field, so authDB stays the one
// thing that decides whether auditing is on: a second field would be one more
// thing every construction site had to remember to set, and forgetting it would
// disable the audit log silently rather than loudly. Recorder is a value wrapping
// one pointer, so deriving it costs nothing.
func (cp *Controlplane) auditor() audit.Recorder {
	return audit.NewRecorder(cp.authDB)
}

// jobForTrigger records a one-agent job for automated work, returning its id (or
// "" when it could not be recorded, which must not stop the work). It is what
// makes a reactor's converge visible in /jobs and on the job event stream rather
// than only in one agent's task history.
func (cp *Controlplane) jobForTrigger(organisationId uuid.UUID, function, trigger, agentId string) string {

	job := &types.Job{
		Id:             uuid.New().String(),
		OrganisationId: organisationId,
		Trigger:        trigger,
		Function:       function,
		Targets:        1,
		CreatedAt:      time.Now(),
	}
	if err := cp.storage.CreateJob(job); err != nil {
		slog.Error("recording a job for automated work failed",
			slog.String("trigger", trigger), slog.String("agent_id", agentId), slog.Any("error", err))
		return ""
	}
	return job.Id
}

// authorizeAgent decides whether a register/heartbeat payload may act, and
// resolves the organisation it belongs to.
//
// The order is what matters. An agent that has **enrolled** is authorised by its
// own credential and by nothing else: presenting the organisation token for an
// enrolled id is refused, because otherwise the per-agent credential would be a
// suggestion rather than a boundary - anyone with the org token could still
// speak as any host in the fleet, which is the hole identity exists to close.
//
// An agent with no identity yet falls back to the previous behaviour: an
// organisation enrolment token admits it into that organisation, the global
// AGENT_TOKEN admits it as unassigned, and an empty global token with no
// database disables the check (the development default). That fallback is what
// keeps an agent too old to enrol converging instead of dropping off the fleet.
func (cp *Controlplane) authorizeAgent(agentId string, payload map[string]interface{}) (uuid.UUID, bool) {
	organisationId, authorized := cp.decideAgentAuth(agentId, payload)
	// Counted here rather than at each return below, so a new refusal path cannot
	// be added without being counted. A refused agent is the shape an
	// impersonation attempt takes, and it produces no HTTP status to alert on.
	cp.metrics.observeAgentAuth(authorized)
	return organisationId, authorized
}

func (cp *Controlplane) decideAgentAuth(agentId string, payload map[string]interface{}) (uuid.UUID, bool) {

	token, _ := payload["token"].(string)

	if organisationId, enrolled, ok := cp.identityFor(agentId, token); enrolled {
		if !ok {
			slog.Warn("rejecting agent: credential does not match the enrolled identity",
				slog.String("agent_id", agentId))
		}
		return organisationId, ok
	}

	if cp.authDB != nil {
		organisationId, err := queries.OrganisationByAgentToken(cp.authDB, token)
		if err != nil {
			slog.Error("resolving agent token failed", slog.Any("error", err))
		}
		if organisationId != uuid.Nil {
			return organisationId, true
		}
	}

	if cp.agentToken == "" {
		return uuid.Nil, true
	}

	// Constant time: the comparison is against a shared secret, and `==` on a
	// secret is the kind of thing that is correct until the secret changes shape.
	return uuid.Nil, subtle.ConstantTimeCompare([]byte(token), []byte(cp.agentToken)) == 1
}

// EnableAuthentication turns on GitHub-auth and the org/teams/users/invitations
// API, backed by the given database and configuration.
func (cp *Controlplane) EnableAuthentication(db *sql.DB, cfg variables.ServerServiceConfiguration) {
	cp.authDB = db
	cp.authConfig = cfg
	cp.githubApp = githubapp.New(cfg.GithubAppId, cfg.GithubAppPrivateKey)
	cp.gitsync = gitsync.New(db, cfg, cp.githubApp, cp.auditor(), cp, cp.convergeOnSync)

	// Seed the partial-converge baseline from the last dispatch persisted before
	// the restart, so the next config-change converge sends only what changed
	// rather than a full state to the whole fleet.
	if states, err := queries.LoadDispatchedStates(db); err != nil {
		slog.Error("loading dispatched state baseline failed", slog.Any("error", err))
	} else if len(states) > 0 {
		cp.dispatchMu.Lock()
		cp.lastDispatched = states
		cp.dispatchMu.Unlock()
		slog.Info("restored partial-converge baseline", slog.Int("count", len(states)))
	}
}

// Start subscribes to agent messages and serves the HTTP API until the server stops.
func (cp *Controlplane) Start(port string) error {

	err := cp.messageBus.SubscribeControlplane(cp.handleAgentMessage)
	if err != nil {
		return err
	}

	err = cp.messageBus.RespondArtifacts(cp.handleArtifactRequest)
	if err != nil {
		return err
	}

	err = cp.messageBus.RespondEnrolments(cp.handleEnrolment)
	if err != nil {
		return err
	}

	go cp.watchAgentLiveness()
	if cp.driftInterval > 0 {
		go cp.watchDrift()
	} else {
		slog.Info("drift check disabled (DRIFT_INTERVAL=0); converges run on git sync, reactors, and schedules only")
	}
	go cp.watchTaskTimeouts()
	if cp.authDB != nil {
		go cp.gitsync.Watch()
		go cp.gitsync.BootstrapSource()
		go cp.gitsync.BootstrapAgentToken()
		go cp.watchSchedules()
		if cp.retentionDays > 0 {
			go cp.watchRetention()
		}
		if err := cp.startReactorEngine(); err != nil {
			return err
		}
	}

	router := cp.buildRouter()

	slog.Info("controlplane starting", slog.String("port", port))
	// instrument outermost, so it counts a request the CORS layer answers itself
	// and one that matches no route at all.
	return http.ListenAndServe(":"+port, cp.instrument(router, corsMiddleware(router)))
}

// buildRouter assembles the HTTP routes. When authentication is enabled, the
// agent/task routes and the org/teams/users/invitations routes are guarded by
// the JWT middleware; the OAuth endpoints, invitation preview/accept, and the
// health check stay public. Without authentication every route is open.
func (cp *Controlplane) buildRouter() *mux.Router {

	router := mux.NewRouter()

	router.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}).Methods("GET")

	// Prometheus scrape target (public, like /health).
	router.HandleFunc("/metrics", cp.metricsHandler).Methods("GET")

	// Build identity (public, like /health): what an operator checks mid-rollout,
	// and what lets a console notice it is talking to a controlplane older than
	// the one it was built against.
	router.HandleFunc("/version", cp.versionHandler).Methods("GET")

	// Which sign-in methods this deployment offers. Public and registered in
	// every mode (it is read before a session exists), so the login page offers
	// what actually works here instead of a GitHub button on a stack that has no
	// OAuth app configured.
	router.HandleFunc("/authentication/methods", cp.authenticationMethods).Methods("GET")

	if cp.authDB == nil {
		cp.registerAgentRoutes(router)
		return router
	}

	db := cp.authDB
	cfg := cp.authConfig

	// Public authentication endpoints (no session required).
	router.HandleFunc("/authentication/github", handlers.GithubLogin(cfg)).Methods("GET")
	router.HandleFunc("/authentication/github/callback", handlers.GithubCallback(cfg, db)).Methods("GET")
	router.HandleFunc("/authentication/logout", handlers.Logout()).Methods("POST")

	// Username/password login, only when configured (BASIC_AUTH_USER/PASSWORD).
	if cfg.BasicAuthUser != "" && cfg.BasicAuthPassword != "" {
		router.HandleFunc("/authentication/login", handlers.BasicLogin(cfg, db)).Methods("POST")
	}

	// Public invitation endpoints, addressed by token.
	router.HandleFunc("/invitations/{token}", handlers.GetInvitation(db)).Methods("GET")
	router.HandleFunc("/invitations/{token}/accept", handlers.AcceptInvitation(cfg, db)).Methods("POST")

	// Public git-source webhook: the URL carries the org's webhook secret
	// (a capability URL), so a forge push can trigger a sync without a session.
	router.HandleFunc("/git-source/webhook/{secret}", cp.gitsync.WebhookHandler).Methods("POST")

	// Protected routes: everything below requires a valid session.
	protected := router.NewRoute().Subrouter()
	protected.Use(middlewares.AuthenticationMiddleware(cfg))

	cp.registerAgentRoutes(protected)

	protected.HandleFunc("/user", handlers.GetUser(db)).Methods("GET")
	protected.HandleFunc("/user", handlers.UpdateUser(cfg, db)).Methods("PATCH")

	protected.HandleFunc("/organisation/members", handlers.GetMembers(db)).Methods("GET")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.UpdateMemberRole(db)).Methods("PATCH")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.RemoveMember(db)).Methods("DELETE")

	// Read-only: entries are appended by the controlplane on the request path and
	// pruned by retention. There is deliberately no write or delete route.
	protected.HandleFunc("/audit", handlers.ListAudit(db)).Methods("GET")

	protected.HandleFunc("/teams", handlers.ListTeams(db)).Methods("GET")
	protected.HandleFunc("/teams", handlers.CreateTeam(db)).Methods("POST")
	protected.HandleFunc("/teams/{team_id}", handlers.RenameTeam(db)).Methods("PATCH")
	protected.HandleFunc("/teams/{team_id}", handlers.DeleteTeam(db)).Methods("DELETE")
	protected.HandleFunc("/teams/{team_id}/members", handlers.ListTeamMembers(db)).Methods("GET")
	protected.HandleFunc("/teams/{team_id}/members", handlers.AddTeamMember(db)).Methods("POST")
	protected.HandleFunc("/teams/{team_id}/members/{user_id}", handlers.RemoveTeamMember(db)).Methods("DELETE")
	protected.HandleFunc("/teams/{team_id}/agents", cp.listTeamAgents).Methods("GET")

	protected.HandleFunc("/invitations", handlers.ListInvitations(db)).Methods("GET")
	protected.HandleFunc("/invitations", handlers.CreateInvitation(db)).Methods("POST")
	protected.HandleFunc("/invitations/{invitation_id}", handlers.RevokeInvitation(db)).Methods("DELETE")

	// Agent identities: who has enrolled, who is waiting, and revoking one so a
	// host must enrol again. Read is org-scoped; the two writes are manager-only,
	// since approving an agent admits it to the organisation's rendered state.
	protected.HandleFunc("/agents/enrolments", cp.listEnrolments).Methods("GET")
	protected.HandleFunc("/agents/{id}/enrolment", cp.acceptEnrolment).Methods("POST")
	protected.HandleFunc("/agents/{id}/enrolment", cp.revokeEnrolment).Methods("DELETE")

	protected.HandleFunc("/agents/{id}/teams", handlers.GetAgentTeams(db)).Methods("GET")
	protected.HandleFunc("/agents/{id}/teams", handlers.SetAgentTeams(db)).Methods("PUT")

	// Profiles, values, and modules are read-only over the API: they are managed
	// as code in a git source (konfig.hcl) and reconciled by the controlplane.
	// Listing is enough to inspect what synced; the git repo is the detail view.
	protected.HandleFunc("/profiles", handlers.ListProfiles(db)).Methods("GET")
	protected.HandleFunc("/profiles/{id}/converge", cp.convergeProfile).Methods("POST")
	protected.HandleFunc("/profiles/{id}/test", cp.testProfile).Methods("POST")
	protected.HandleFunc("/values", handlers.ListValues(db)).Methods("GET")
	protected.HandleFunc("/modules", handlers.ListModules(db)).Methods("GET")

	protected.HandleFunc("/files", handlers.ListFiles(db)).Methods("GET")
	protected.HandleFunc("/files/{name:.+}", handlers.GetFile(db)).Methods("GET")
	protected.HandleFunc("/files/{name:.+}", handlers.UploadFile(db)).Methods("PUT")
	protected.HandleFunc("/files/{name:.+}", handlers.DeleteFile(db)).Methods("DELETE")

	protected.HandleFunc("/git-source", handlers.GetGitSource(db)).Methods("GET")
	protected.HandleFunc("/git-source", handlers.PutGitSource(db)).Methods("PUT")
	protected.HandleFunc("/git-source", handlers.DeleteGitSource(db)).Methods("DELETE")
	protected.HandleFunc("/git-source/sync", cp.gitsync.SyncNowHandler).Methods("POST")
	// A plan reads a ref and writes nothing, which is why it sits beside the git
	// source rather than under it: the point is to run it on a branch that has
	// not been synced and never will be until it merges.
	protected.HandleFunc("/plan", cp.planRef).Methods("POST")
	protected.HandleFunc("/git-source/github/install", cp.gitsync.GithubAppInstallHandler).Methods("GET")
	protected.HandleFunc("/git-source/github/setup", cp.gitsync.GithubAppSetupHandler).Methods("GET")

	// Reactors, orchestrations, and schedules are read-only over the API: they
	// are declared in the git source's konfig.hcl and reconciled on sync, like
	// profiles. Running an orchestration remains an API action (a trigger, not
	// a definition).
	protected.HandleFunc("/reactors", handlers.ListReactors(db)).Methods("GET")
	protected.HandleFunc("/reactors/{id}", handlers.GetReactor(db)).Methods("GET")

	protected.HandleFunc("/orchestrations", handlers.ListOrchestrations(db)).Methods("GET")
	protected.HandleFunc("/orchestrations/{id}", handlers.GetOrchestration(db)).Methods("GET")
	protected.HandleFunc("/orchestrations/{id}/run", cp.runOrchestration).Methods("POST")
	protected.HandleFunc("/orchestration-runs", cp.listOrchestrationRuns).Methods("GET")
	protected.HandleFunc("/orchestration-runs/{id}", cp.getOrchestrationRun).Methods("GET")

	protected.HandleFunc("/schedules", handlers.ListSchedules(db)).Methods("GET")
	protected.HandleFunc("/schedules/{id}", handlers.GetSchedule(db)).Methods("GET")

	// SSH inventory, declared in konfig.hcl and reconciled on sync (read-only).
	protected.HandleFunc("/ssh-hosts", handlers.ListSSHHosts(db)).Methods("GET")

	protected.HandleFunc("/organisation/agent-token", handlers.GetAgentToken(db)).Methods("GET")
	protected.HandleFunc("/organisation/agent-token", handlers.RegenerateAgentToken(db)).Methods("POST")

	protected.HandleFunc("/organisation/sealing-key", cp.getSealingKey).Methods("GET")

	return router
}

// registerAgentRoutes registers the agent and task API routes on the given router.
func (cp *Controlplane) registerAgentRoutes(router *mux.Router) {

	router.HandleFunc("/agents", cp.listAgents).Methods("GET")
	router.HandleFunc("/agents/tasks/latest", cp.listLatestStateTasks).Methods("GET")
	router.HandleFunc("/agents/converge-summary", cp.agentsConvergeSummary).Methods("GET")
	router.HandleFunc("/agents/{id}", cp.getAgent).Methods("GET")
	router.HandleFunc("/agents/{id}", cp.deleteAgent).Methods("DELETE")
	router.HandleFunc("/agents/{id}/tasks", cp.createTask).Methods("POST")
	router.HandleFunc("/agents/{id}/tasks", cp.listAgentTasks).Methods("GET")
	router.HandleFunc("/agents/{id}/apply", cp.applyConfig).Methods("POST")
	router.HandleFunc("/agents/{id}/test", cp.testAgent).Methods("POST")
	router.HandleFunc("/agents/{id}/state", cp.getAgentState).Methods("GET")
	router.HandleFunc("/agents/{id}/profiles", cp.getAgentProfiles).Methods("GET")
	router.HandleFunc("/tasks/{id}", cp.getTask).Methods("GET")
	router.HandleFunc("/run", cp.run).Methods("POST")
	router.HandleFunc("/jobs", cp.listJobs).Methods("GET")
	router.HandleFunc("/jobs/{id}", cp.getJob).Methods("GET")
	router.HandleFunc("/jobs/{id}/stream", cp.streamJob).Methods("GET")
	router.HandleFunc("/jobs/{id}/cancel", cp.cancelJobHandler).Methods("POST")
	router.HandleFunc("/jobs/{id}/rerun", cp.rerunJob).Methods("POST")
	router.HandleFunc("/events/stream", cp.streamEvents).Methods("GET")
}

// corsMiddleware allows the browser client to call the API from another origin.
func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Cookie-based auth requires a concrete origin (not "*") plus credentials,
		// so echo the caller's Origin when present.
		origin := r.Header.Get("Origin")
		if origin == "" {
			origin = "*"
		}
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		// Authorization is needed for the browser's username/password sign-in,
		// which is HTTP Basic: without it the preflight fails and the console has
		// no way in on a deployment with no GitHub OAuth app.
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func (cp *Controlplane) watchAgentLiveness() {

	ticker := time.NewTicker(livenessCheckInterval)
	defer ticker.Stop()

	for range ticker.C {
		cutoff := time.Now().Add(-agentOfflineAfter)

		// Emit an offline event for each agent about to flip, before the bulk
		// mark, so the events name the agents that went away.
		if agents, err := cp.storage.ListAgents(); err == nil {
			for _, agent := range agents {
				if agent.Status == types.AgentStatusOnline && agent.LastSeen.Before(cutoff) {
					cp.emitEvent("agent", "offline", agent.Id, agent.OrganisationId, nil)
				}
			}
		}

		err := cp.storage.MarkStaleAgentsOffline(cutoff)
		if err != nil {
			slog.Error("failed to mark stale agents offline", slog.Any("error", err))
		}
	}
}

// watchTaskTimeouts periodically fails tasks that have been dispatched but never
// reported a result: typically because the target agent went away.
func (cp *Controlplane) watchTaskTimeouts() {

	ticker := time.NewTicker(taskTimeoutCheckInterval)
	defer ticker.Stop()

	for range ticker.C {
		cutoff := time.Now().Add(-taskTimeout)

		failed, err := cp.storage.FailStaleTasks(cutoff, "task timed out: no result from agent")
		if err != nil {
			slog.Error("task timeout sweep failed", slog.Any("error", err))
			continue
		}
		if failed > 0 {
			slog.Info("failed timed-out tasks", slog.Int("count", failed))
			// An agent that stopped answering mid-task is invisible in an outcome
			// count: the task has no result to be counted from.
			cp.metrics.observeTimeout(failed)
		}
	}
}

// orgToken renders an org id as an event subject token, empty for the nil org.
func orgToken(orgId uuid.UUID) string {
	if orgId == uuid.Nil {
		return ""
	}
	return orgId.String()
}

// emitEvent publishes a fleet event on the org's events subject. A failure to
// publish is logged, not fatal: events are a notification stream, not a
// system-of-record.
//
// The publish is handed to a worker rather than done inline. Ingest runs on the
// single NATS subscription callback, and with JetStream a publish is a
// synchronous round trip to the broker: emitting inline put a broker RTT in front
// of every message the fleet sends, so a thousand agents' heartbeats and results
// queued behind one acknowledgement each. The queue is bounded and drops rather
// than blocks, because backpressure on a notification stream must never become
// backpressure on ingest.
func (cp *Controlplane) emitEvent(category, name, agentId string, orgId uuid.UUID, data map[string]interface{}) {
	// Events are best-effort: with no message bus (unit tests) there is nothing
	// to publish to, and a fleet event is never worth a panic.
	if cp.messageBus == nil {
		return
	}
	event := &types.Event{
		Id:        uuid.New().String(),
		OrgId:     orgToken(orgId),
		Category:  category,
		Name:      name,
		AgentId:   agentId,
		Data:      data,
		Timestamp: time.Now(),
	}
	select {
	case cp.events <- event:
	default:
		// The stream is behind by a whole buffer. Dropping is the honest failure:
		// the alternative is holding up the fleet's ingest to deliver a notification.
		slog.Warn("event queue full, dropping event", slog.String("category", category), slog.String("event", name))
	}
}

// eventQueueSize is how many events may be waiting to publish before ingest
// starts dropping them. Large enough to absorb a fleet-wide converge's results,
// small enough that a broker outage cannot grow it without bound.
const eventQueueSize = 4096

// publishEvents drains the queue onto the bus. One worker, so events keep the
// order they were emitted in.
func (cp *Controlplane) publishEvents() {
	for event := range cp.events {
		if err := cp.messageBus.PublishEvent(event); err != nil {
			slog.Error("failed to publish event", slog.String("category", event.Category), slog.String("event", event.Name), slog.Any("error", err))
		}
	}
}

func (cp *Controlplane) handleAgentMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeHeartbeat:
		cp.handleHeartbeat(message)
	case types.MessageTypeRegister:
		cp.handleAgentRegistration(message)
	case types.MessageTypeTaskAck:
		cp.handleTaskAck(message)
	case types.MessageTypeTaskResult:
		cp.handleTaskResult(message)
	case types.MessageTypeEvent:
		cp.handleAgentEvent(message)
	}
}

// handleAgentEvent republishes an agent-originated event (a beacon firing) on
// the fleet event stream, scoped to the organisation the agent's token belongs
// to. The token authorises the event, so an agent can only raise events within
// its own org.
func (cp *Controlplane) handleAgentEvent(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		slog.Warn("dropping event from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(message.AgentId, payload)
	if !authorized {
		slog.Warn("rejecting event from agent: invalid token", slog.String("agent_id", message.AgentId))
		return
	}

	name, _ := payload["event"].(string)
	if name == "" {
		slog.Warn("dropping event from agent: missing event name", slog.String("agent_id", message.AgentId))
		return
	}

	data := map[string]interface{}{}
	if raw, ok := payload["data"].(map[string]interface{}); ok {
		data = raw
	}
	if beacon, ok := payload["beacon"].(string); ok && beacon != "" {
		data["beacon"] = beacon
	}

	cp.emitEvent("beacon", name, message.AgentId, organisationId, data)
}

// reactorCooldown is the minimum interval between converge/run firings of the
// same reactor for the same agent, a backstop against runaway reactor loops.
const reactorCooldown = 5 * time.Second

// startReactorEngine subscribes the controlplane to the fleet event stream so
// stored reactors can fire on matching events. It runs only in auth mode, where
// reactors (org-scoped, postgres-backed) exist.
func (cp *Controlplane) startReactorEngine() error {
	_, err := cp.messageBus.SubscribeEvents("events.>", cp.handleReactorEvent)
	return err
}

// handleReactorEvent fires every reactor in the event's organisation whose
// pattern matches the event.
func (cp *Controlplane) handleReactorEvent(event *types.Event) {

	if cp.authDB == nil || event.OrgId == "" {
		return
	}

	organisationId, err := uuid.Parse(event.OrgId)
	if err != nil {
		return
	}

	reactors, err := queries.MatchReactors(cp.authDB, organisationId, event.Category, event.Name)
	if err != nil {
		slog.Error("reactor match failed", slog.Any("error", err))
		return
	}

	for _, reactor := range reactors {
		// A reactor firing is itself fleet activity worth seeing: without this, an
		// automated action is invisible on the stream the reactor engine reads, and
		// "what restarted traefik forty times last week" has no answer.
		//
		// Never emitted for a reactor-category trigger. A reactor declared with no
		// category matches everything, so it would match its own fired event and
		// loop at bus speed - and a webhook action carries no cooldown to slow it.
		if event.Category != "reactor" {
			cp.emitEvent("reactor", "fired", event.AgentId, organisationId, map[string]interface{}{
				"reactor":          reactor.Name,
				"reactor_id":       reactor.Id.String(),
				"action":           reactor.Action,
				"trigger_category": event.Category,
				"trigger_event":    event.Name,
				"trigger_id":       event.Id,
			})
		}
		go cp.fireReactor(reactor, event)
	}
}

// fireReactor runs a matched reactor's action against the agent the event names.
func (cp *Controlplane) fireReactor(reactor types.Reactor, event *types.Event) {

	switch reactor.Action {
	case types.ReactorActionConverge:
		if event.AgentId == "" || !cp.allowReactorFire(reactor.Id.String(), event.AgentId) {
			return
		}
		slog.Info("reactor converging agent", slog.String("reactor", reactor.Name), slog.String("agent_id", event.AgentId), slog.String("category", event.Category), slog.String("event", event.Name))
		// Automated work is the work least likely to be remembered afterwards, so
		// it is the work most worth attributing: an incident review asks what
		// converged this host at 03:00, and the answer is a rule and the event
		// that tripped it, not a person.
		cp.auditor().Machine(reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			types.AuditAgentConverge, event.AgentId,
			map[string]interface{}{"category": event.Category, "event": event.Name})
		// A reactor's work gets a job of its own, so an automated fleet action is
		// discoverable in /jobs like an operator's. Before this it dispatched with
		// an empty job id: forty converged hosts left forty loose task rows and no
		// record that one rule caused them.
		jobId := cp.jobForTrigger(reactor.OrganisationId, "converge", "reactor "+reactor.Name, event.AgentId)
		// A reactor fires to fix something now, so it must do the full check pass.
		cp.convergeForJob(event.AgentId, dispatchFull, jobId)

	case types.ReactorActionRun:
		if event.AgentId == "" || !cp.allowReactorFire(reactor.Id.String(), event.AgentId) {
			return
		}
		taskType, payload, err := resolveFunction(reactor.Function, reactor.Args)
		if err != nil {
			slog.Error("reactor function resolution failed", slog.String("reactor", reactor.Name), slog.Any("error", err))
			return
		}
		slog.Info("reactor running function", slog.String("reactor", reactor.Name), slog.String("function", reactor.Function), slog.String("agent_id", event.AgentId))
		// The function, never its args: a reactor's args can carry a command line.
		cp.auditor().Machine(reactor.OrganisationId, types.ActorReactor, "reactor "+reactor.Name,
			audit.ActionFor(reactor.Function), event.AgentId,
			map[string]interface{}{"function": reactor.Function, "category": event.Category, "event": event.Name})
		jobId := cp.jobForTrigger(reactor.OrganisationId, reactor.Function, "reactor "+reactor.Name, event.AgentId)
		if _, err := cp.dispatchTask(event.AgentId, jobId, taskType, payload); err != nil {
			slog.Error("reactor dispatch failed", slog.String("reactor", reactor.Name), slog.Any("error", err))
		}

	case types.ReactorActionWebhook:
		cp.postReactorWebhook(reactor, event)
	}
}

// allowReactorFire reports whether a converge/run reactor may fire for an agent
// now, enforcing the per-reactor+agent cooldown.
func (cp *Controlplane) allowReactorFire(reactorId, agentId string) bool {

	cp.reactorMu.Lock()
	defer cp.reactorMu.Unlock()

	if cp.reactorFired == nil {
		cp.reactorFired = map[string]time.Time{}
	}

	key := reactorId + ":" + agentId
	now := time.Now()
	if last, ok := cp.reactorFired[key]; ok && now.Sub(last) < reactorCooldown {
		return false
	}
	cp.reactorFired[key] = now
	return true
}

// postReactorWebhook POSTs the event as JSON to the reactor's webhook URL.
// webhookAttempts is how many times a reactor webhook is tried before it is
// given up on, and the backoff between them. Three attempts over a few seconds
// covers a sink restarting or briefly rate-limiting, which is the common case;
// anything longer belongs to the sink's own alerting rather than to a retry loop
// holding a goroutine open.
const webhookAttempts = 3

var webhookBackoff = []time.Duration{time.Second, 3 * time.Second}

// webhookSignatureEnv holds the shared secret reactor webhooks are signed with.
// Unset means unsigned, which is the existing behaviour.
const webhookSignatureEnv = "REACTOR_WEBHOOK_SECRET"

// postReactorWebhook delivers an event to a reactor's webhook.
//
// The response status used to be ignored entirely, so a sink returning 500 was
// indistinguishable from success: konfig's flagship pattern ended at a POST it
// never checked. The status is read now, a failure is retried with backoff, and
// the body is signed when a secret is configured, so a receiver can tell an
// event from konfig apart from anything else that can reach its URL.
func (cp *Controlplane) postReactorWebhook(reactor types.Reactor, event *types.Event) {

	data, err := json.Marshal(event)
	if err != nil {
		return
	}

	client := &http.Client{Timeout: 10 * time.Second}

	for attempt := 0; attempt < webhookAttempts; attempt++ {

		if attempt > 0 {
			time.Sleep(webhookBackoff[attempt-1])
		}

		request, err := http.NewRequest(http.MethodPost, reactor.WebhookURL, bytes.NewReader(data))
		if err != nil {
			slog.Error("reactor webhook url is unusable", slog.String("reactor", reactor.Name), slog.Any("error", err))
			return
		}
		request.Header.Set("Content-Type", "application/json")
		// HMAC over the exact bytes sent, so a receiver verifies the payload it
		// got rather than a re-serialisation of it.
		if secret := os.Getenv(webhookSignatureEnv); secret != "" {
			mac := hmac.New(sha256.New, []byte(secret))
			mac.Write(data)
			request.Header.Set("X-Konfig-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
		}

		response, err := client.Do(request)
		if err != nil {
			slog.Error("reactor webhook failed",
				slog.String("reactor", reactor.Name), slog.String("url", reactor.WebhookURL),
				slog.Int("attempt", attempt+1), slog.Any("error", err))
			continue
		}
		status := response.StatusCode
		response.Body.Close()

		if status < 400 {
			return
		}
		// 4xx is the sink rejecting this event: retrying sends it the same thing
		// again, so only 5xx and transport failures are worth another attempt.
		if status < 500 {
			slog.Error("reactor webhook rejected",
				slog.String("reactor", reactor.Name), slog.Int("status", status))
			return
		}
		slog.Warn("reactor webhook returned an error status",
			slog.String("reactor", reactor.Name), slog.Int("status", status), slog.Int("attempt", attempt+1))
	}

	slog.Error("reactor webhook gave up",
		slog.String("reactor", reactor.Name), slog.Int("attempts", webhookAttempts))
}

func (cp *Controlplane) handleAgentRegistration(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		slog.Warn("dropping register message from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(message.AgentId, payload)
	if !authorized {
		slog.Warn("rejecting registration from agent: invalid token", slog.String("agent_id", message.AgentId))
		return
	}

	name, ok := payload["name"].(string)
	if !ok {
		slog.Warn("dropping register message from agent: missing name", slog.String("agent_id", message.AgentId))
		return
	}

	agent := &types.Agent{
		Id:             message.AgentId,
		Name:           name,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          factsFromPayload(payload),
		OrganisationId: organisationId,
	}

	cp.storage.CreateAgent(agent)
	slog.Info("agent registered", slog.String("agent_id", agent.Id))

	cp.emitEvent("agent", "registered", agent.Id, organisationId, map[string]interface{}{"name": name, "facts": agent.Facts})

	// A registration means the agent (re)connected: re-issue its desired state.
	// Fast: a reconnect with unchanged state is a no-op the agent can skip; the
	// drift check catches anything that changed while it was gone.
	cp.converge(agent.Id, dispatchFast)
}

func (cp *Controlplane) handleHeartbeat(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		slog.Warn("dropping heartbeat from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(message.AgentId, payload)
	if !authorized {
		slog.Warn("rejecting heartbeat from agent: invalid token", slog.String("agent_id", message.AgentId))
		return
	}

	name, _ := payload["name"].(string)
	facts := factsFromPayload(payload)

	agent := &types.Agent{
		Id:             message.AgentId,
		Name:           name,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          facts,
		OrganisationId: organisationId,
	}

	// A heartbeat refreshes the agent record. Reconverge only when it is new or
	// its facts/organisation changed, so re-labelling an agent re-targets it
	// promptly without dispatching on every 10-second beat.
	existing, err := cp.storage.GetAgent(message.AgentId)
	changed := err != nil || !factsEqual(existing.Facts, facts) || existing.OrganisationId != organisationId
	cameOnline := err != nil || existing.Status != types.AgentStatusOnline

	cp.storage.CreateAgent(agent)

	if cameOnline {
		cp.emitEvent("agent", "online", agent.Id, organisationId, nil)
	}

	if joinedOrganisation(existing, err, organisationId) {
		cp.emitEvent("agent", "registered", agent.Id, organisationId, map[string]interface{}{"name": name, "facts": facts})
	}

	if changed {
		// Fast: this fires on a facts/org change (state differs → the agent
		// full-passes anyway) or on the controlplane rediscovering a still-running
		// agent after its own restart (state identical → the agent skips, avoiding
		// a fleet-wide check storm).
		cp.converge(agent.Id, dispatchFast)
	}
}

// joinedOrganisation reports whether this heartbeat means the agent joined the
// organisation it now names, so its arrival can be announced there. An
// organisation changes under an agent when its token is rebound, as when a
// compose fleet follows AGENT_ENROLMENT_TOKEN to the organisation created on
// first sign-in: the registration event went to the organisation it left, and
// without this the new organisation's event stream stays blank while its own
// fleet is already converging.
//
// A first sighting (lookupErr set) is not a join: registration already announced
// it. Neither is landing unassigned, which has no organisation to announce in.
func joinedOrganisation(existing *types.Agent, lookupErr error, organisationId uuid.UUID) bool {

	if lookupErr != nil || existing == nil || organisationId == uuid.Nil {
		return false
	}

	return existing.OrganisationId != organisationId
}

// factsEqual reports whether two fact maps hold the same key/value pairs.
func factsEqual(left, right map[string]string) bool {

	if len(left) != len(right) {
		return false
	}

	for key, value := range left {
		if right[key] != value {
			return false
		}
	}

	return true
}

func factsFromPayload(payload map[string]interface{}) map[string]string {

	facts := map[string]string{}

	raw, ok := payload["facts"].(map[string]interface{})
	if !ok {
		return facts
	}

	for key, value := range raw {
		if text, ok := value.(string); ok {
			facts[key] = text
		}
	}

	return facts
}

// converge re-dispatches the agent's effective desired state; applying it is
// idempotent on the agent, so unchanged resources report "unchanged".
// mode selects how the agent's desired state is dispatched (full / fast / partial);
// see dispatchMode.
func (cp *Controlplane) converge(agentId string, mode dispatchMode) {
	cp.convergeForJob(agentId, mode, "")
}

// convergeForJob is converge with the job the work belongs to, so an automated
// converge's task is discoverable through /jobs rather than only in the agent's
// own history.
func (cp *Controlplane) convergeForJob(agentId string, mode dispatchMode, jobId string) {

	agent, err := cp.storage.GetAgent(agentId)
	if err != nil {
		slog.Error("failed to load agent for converge", slog.String("agent_id", agentId), slog.Any("error", err))
		return
	}

	state := cp.computeDesiredState(agent)

	cp.dispatchDesiredState(agentId, state, mode, jobId)
}

// stateSource is one layer of an agent's effective desired state, tagged with
// the origin (manual apply / profile / module) that produced it. Layers are
// ordered lowest priority first.
type stateSource struct {
	source types.ResourceSource
	state  types.DesiredState
}

// orderedStates returns the layers that make up an agent's effective desired
// state, lowest priority first: matching profiles (and the modules they
// include) followed by the per-agent manual apply, which therefore wins a
// conflict. Both computeDesiredState and the state API derive from this so the
// merged state and its per-resource attribution never drift apart.
func (cp *Controlplane) orderedStates(agent *types.Agent, reveal bool) []stateSource {

	ordered := []stateSource{}

	if cp.authDB != nil && agent.OrganisationId != uuid.Nil {
		ordered = append(ordered, cp.matchedProfileStates(agent, reveal)...)
	}

	manual, err := cp.storage.GetDesiredState(agent.Id)
	if err != nil {
		slog.Error("failed to load manual desired state for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
	} else {
		ordered = append(ordered, stateSource{source: types.ResourceSource{Origin: "manual"}, state: manual})
	}

	return ordered
}

// mergeStates flattens ordered layers into the effective desired state.
func mergeStates(sources []stateSource) types.DesiredState {
	states := make([]types.DesiredState, len(sources))
	for i, source := range sources {
		states[i] = source.state
	}
	return targeting.Merge(states)
}

// stateProvenance maps each resource id to the layer that last set it: the same
// last-wins rule targeting.Merge applies, so the attribution shown in the UI
// matches what actually converges.
func stateProvenance(sources []stateSource) map[string]types.ResourceSource {
	provenance := map[string]types.ResourceSource{}
	for _, source := range sources {
		for _, id := range source.state.ResourceIds() {
			provenance[id] = source.source
		}
	}
	return provenance
}

// computeDesiredState is the effective desired state for an agent: every
// organisation profile whose selector matches the agent's facts (rendered with
// those facts), merged in priority order, with the per-agent manual apply
// layered last so it wins a conflict.
func (cp *Controlplane) computeDesiredState(agent *types.Agent) types.DesiredState {
	return cp.computeDesiredStateMode(agent, true)
}

// computeDesiredStateMode computes an agent's effective state, revealing (dispatch)
// or leaving sealed (display) its secret values. computeDesiredState is the
// reveal=true dispatch path; the state API uses reveal=false.
func (cp *Controlplane) computeDesiredStateMode(agent *types.Agent, reveal bool) types.DesiredState {
	return mergeStates(cp.orderedStates(agent, reveal))
}

// matchedProfileStates renders each matching profile's document (and its
// included modules) into desired-state layers, in the organisation's priority
// order, each tagged with its source.
func (cp *Controlplane) matchedProfileStates(agent *types.Agent, reveal bool) []stateSource {

	profiles, err := cp.cachedProfiles(agent.OrganisationId)
	if err != nil {
		slog.Error("failed to load profiles for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		return nil
	}

	return profileStates(agent, profiles, cp.templateVars(agent, reveal), func(name string) (types.Module, error) {
		return queries.GetModuleByName(cp.authDB, agent.OrganisationId, name)
	})
}

// profileStates is the render itself, with its inputs passed in rather than
// fetched: which profiles, what variables, and how to resolve a module by name.
//
// Extracted so a **plan** can render an agent's would-be state from a manifest
// at some ref using this exact code, rather than a second implementation that
// would drift from the real converge - the same reason the console's selector
// mirror is pinned to `pkg/targeting` by a shared fixture. The controlplane's
// own path passes the database; a plan passes a parsed manifest.
func profileStates(
	agent *types.Agent,
	profiles []types.Profile,
	vars map[string]any,
	moduleByName func(string) (types.Module, error),
) []stateSource {

	sources := []stateSource{}
	for _, profile := range profiles {
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		// Included modules are expanded first; the profile's own document is
		// applied last so it can override what a module produced.
		for _, include := range profile.Includes {
			state, moduleId, err := renderInclude(include, vars, moduleByName)
			if err != nil {
				slog.Error("profile include failed for agent", slog.Any("profile_id", profile.Id), slog.String("module", include.Module), slog.String("agent_id", agent.Id), slog.Any("error", err))
				continue
			}
			sources = append(sources, stateSource{
				source: types.ResourceSource{
					Origin:      "module",
					ProfileId:   profile.Id.String(),
					ProfileName: profile.Name,
					ModuleId:    moduleId,
					ModuleName:  include.Module,
				},
				state: state,
			})
		}

		state, err := config.Parse([]byte(profile.Document), vars)
		if err != nil {
			slog.Error("profile failed to render for agent", slog.Any("profile_id", profile.Id), slog.String("agent_id", agent.Id), slog.Any("error", err))
			continue
		}
		sources = append(sources, stateSource{
			source: types.ResourceSource{
				Origin:      "profile",
				ProfileId:   profile.Id.String(),
				ProfileName: profile.Name,
			},
			state: state,
		})
	}

	return sources
}

// renderInclude resolves a module by name and renders it with the agent's
// template context plus a `params` map of the include's arguments (module
// defaults filled in where the include omits them).
// The resolved module's id is returned alongside the state so the caller can
// attribute the produced resources back to the module.
func renderInclude(
	include types.Include,
	baseVars map[string]any,
	moduleByName func(string) (types.Module, error),
) (types.DesiredState, string, error) {

	module, err := moduleByName(include.Module)
	if err != nil {
		return types.DesiredState{}, "", err
	}

	params := map[string]string{}
	for _, parameter := range module.Parameters {
		params[parameter.Name] = parameter.Value()
	}
	for key, value := range include.Args {
		params[key] = value
	}

	vars := map[string]any{}
	for key, value := range baseVars {
		vars[key] = value
	}
	vars["params"] = params

	state, err := config.Parse([]byte(module.Document), vars)
	return state, module.Id.String(), err
}

// templateVars is the variable context for an agent's HCL documents: its facts plus its id
// and name, and the merged `value` data targeted at it.
func (cp *Controlplane) templateVars(agent *types.Agent, reveal bool) map[string]any {

	vars := map[string]any{
		"agent_id": agent.Id,
		"name":     agent.Name,
	}

	for key, value := range agent.Facts {
		vars[key] = value
	}

	vars["value"] = cp.valueFor(agent, reveal)

	return vars
}

// valueFor merges the data of every value whose selector matches the agent,
// lowest priority first so higher priority wins a key conflict. Secret markers,
// a sealed ENC[...] value or an env://NAME / file://PATH reference, are resolved
// only when reveal is true (the dispatch path); on the display path they are
// left as their marker, so the API never renders a secret's plaintext into a
// returned document.
func (cp *Controlplane) valueFor(agent *types.Agent, reveal bool) map[string]string {

	merged := map[string]string{}

	if cp.authDB == nil || agent.OrganisationId == uuid.Nil {
		return merged
	}

	values, err := cp.cachedValues(agent.OrganisationId)
	if err != nil {
		slog.Error("failed to load values for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		return merged
	}

	hasSecret := false
	for _, value := range values {
		if !targeting.Matches(agent.Facts, value.Selector) {
			continue
		}
		for key, item := range value.Data {
			merged[key] = item
			if isSecretMarker(item) {
				hasSecret = true
			}
		}
	}

	if reveal && hasSecret {
		cp.revealSecrets(agent, merged)
	}

	return merged
}

// isSecretMarker reports whether a value carries a secret to resolve at render
// time rather than a literal: a sealed box or an external reference.
func isSecretMarker(value string) bool {
	return secrets.IsSealed(value) ||
		strings.HasPrefix(value, "env://") ||
		strings.HasPrefix(value, "file://")
}

// revealSecrets resolves every secret marker in place: sealed ENC[...] values
// with the org keypair, and env://NAME / file://PATH references from the
// controlplane's own environment and filesystem (for integrating an existing
// secret manager that populates those). A marker that cannot be resolved is left
// as-is (never a wrong or empty secret) with a logged error, so a
// misconfiguration is visible. Resolved plaintexts are recorded so they can be
// scrubbed from the agent's task reports.
func (cp *Controlplane) revealSecrets(agent *types.Agent, merged map[string]string) {

	var public, private []byte
	if cp.masterKey != nil {
		var err error
		public, private, err = queries.OrgPrivateKey(cp.authDB, agent.OrganisationId, cp.masterKey)
		if err != nil {
			slog.Error("cannot load org key to open sealed values for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		}
	}

	plaintexts := []string{}
	for key, item := range merged {
		var plaintext string
		var err error
		switch {
		case secrets.IsSealed(item):
			if private == nil {
				err = fmt.Errorf("secrets are not enabled (set KONFIG_MASTER_KEY)")
			} else {
				plaintext, err = secrets.Open(public, private, item)
			}
		case strings.HasPrefix(item, "env://"):
			name := strings.TrimPrefix(item, "env://")
			// Allow-listed: the config repo choosing which of the controlplane's
			// own variables to read is exfiltration, not integration.
			if err = envValueAllowed(name, secretEnvAllowList()); err == nil {
				value, ok := os.LookupEnv(name)
				if !ok {
					err = fmt.Errorf("environment variable %q is not set", name)
				}
				plaintext = value
			}
		case strings.HasPrefix(item, "file://"):
			var path string
			if path, err = fileValuePath(strings.TrimPrefix(item, "file://"), secretFileRoot()); err == nil {
				var raw []byte
				raw, err = os.ReadFile(path)
				plaintext = strings.TrimRight(string(raw), "\n")
			}
		default:
			continue
		}
		if err != nil {
			slog.Error("resolving secret value failed", slog.String("value_key", key), slog.String("agent_id", agent.Id), slog.Any("error", err))
			// A secret that will not open is security-relevant and was visible
			// only in a log line: the host converges with the literal ENC[...] or
			// env:// marker in place of the value, which is the fail-closed
			// behaviour, but nothing recorded that it happened. The key name and
			// the reason are recorded; the marker itself is not, since a
			// file:// path is a filesystem layout and an env:// name is a hint.
			//
			// Successful reveals are deliberately not recorded. They happen on
			// every drift converge for every agent holding a secret, so an entry
			// each would bury the log the item above kept deliberately narrow,
			// and the request that caused a dispatch is already audited as
			// agent.apply, agent.converge or run.command.
			cp.auditor().Record(queries.RecordAuditParams{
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

	cp.rememberSecrets(agent.Id, plaintexts)
}

// rememberSecrets records the plaintext secrets last revealed to an agent so a
// later task report from that agent can be scrubbed of them. Each reveal
// replaces the set, so a removed secret stops being tracked.
func (cp *Controlplane) rememberSecrets(agentId string, plaintexts []string) {
	cp.secretsMu.Lock()
	defer cp.secretsMu.Unlock()
	if cp.dispatchedSecrets == nil {
		cp.dispatchedSecrets = map[string][]string{}
	}
	if len(plaintexts) == 0 {
		delete(cp.dispatchedSecrets, agentId)
		return
	}
	cp.dispatchedSecrets[agentId] = plaintexts
}

// scrubSecrets replaces any known plaintext secret for an agent with a redaction
// marker before its task output is stored, so a secret an agent echoes back
// (a failed command, a diff) never lands in the database or the events log.
// note: substring replace over the tracked set; enough for the report path.
func (cp *Controlplane) scrubSecrets(agentId, text string) string {
	cp.secretsMu.Lock()
	plaintexts := cp.dispatchedSecrets[agentId]
	cp.secretsMu.Unlock()
	for _, plaintext := range plaintexts {
		if plaintext != "" {
			text = strings.ReplaceAll(text, plaintext, "[redacted]")
		}
	}
	return text
}

// dispatchDesiredState sends an agent's desired state as a single state run, so
// the agent can order the resources by their requisites and propagate change
// between them (a watch restarting a service). The mode selects how much is sent
// (see dispatchMode). It returns the created task, or nil when there is nothing
// to send or dispatch failed.
func (cp *Controlplane) dispatchDesiredState(agentId string, state types.DesiredState, mode dispatchMode, jobId string) []*types.Task {

	// Resolve konfig:// sources up front so the state we track as the baseline
	// carries source_hash: a changed artifact then reads as a changed resource
	// in the next partial diff. (dispatchStateRun resolves again; it is idempotent
	// and a no-op when there are no sources.)
	cp.resolveFileSources(agentId, &state)

	previous, hadPrevious := cp.getLastDispatched(agentId)
	cp.setLastDispatched(agentId, state)

	toSend := state
	if mode == dispatchPartial && hadPrevious {
		// Only the resources that changed since the last dispatch, plus their
		// requisite closure. With no baseline (first dispatch, or after a restart)
		// we fall through and send the full state.
		toSend = targeting.PartialState(previous, state)
	}

	if toSend.IsEmpty() {
		return []*types.Task{}
	}

	task, err := cp.dispatchStateRun(agentId, jobId, toSend, false, mode == dispatchFast)
	if err != nil {
		slog.Error("failed to dispatch state run to agent", slog.String("agent_id", agentId), slog.Any("error", err))
		return []*types.Task{}
	}

	return []*types.Task{task}
}

func (cp *Controlplane) getLastDispatched(agentId string) (types.DesiredState, bool) {
	cp.dispatchMu.Lock()
	defer cp.dispatchMu.Unlock()
	state, ok := cp.lastDispatched[agentId]
	return state, ok
}

func (cp *Controlplane) setLastDispatched(agentId string, state types.DesiredState) {
	cp.dispatchMu.Lock()
	cp.lastDispatched[agentId] = state
	cp.dispatchMu.Unlock()

	// Persist so the diff survives a restart. Best effort: a write failure only
	// costs a full converge next time, so it must never block a dispatch.
	if cp.authDB != nil {
		if err := queries.SaveDispatchedState(cp.authDB, agentId, state); err != nil {
			slog.Error("persisting dispatched state for agent failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
}

func (cp *Controlplane) forgetLastDispatched(agentId string) {
	cp.dispatchMu.Lock()
	delete(cp.lastDispatched, agentId)
	cp.dispatchMu.Unlock()

	if cp.authDB != nil {
		if err := queries.DeleteDispatchedState(cp.authDB, agentId); err != nil {
			slog.Error("forgetting dispatched state for agent failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
}

// dispatchStateRun sends a state task carrying the whole desired state. When
// test is true the agent reports what would change without writing anything.
// When fast is true the agent may skip the check pass if the state is unchanged
// since its last clean converge. jobId, when non-empty, links the task to a job.
func (cp *Controlplane) dispatchStateRun(agentId, jobId string, state types.DesiredState, test, fast bool) (*types.Task, error) {

	cp.resolveFileSources(agentId, &state)

	payload := map[string]interface{}{
		"state": state,
		"test":  test,
		"fast":  fast,
	}

	return cp.dispatchTask(agentId, jobId, "state", payload)
}

// resolveFileSources inlines the content of any file resource that references
// the org file store (source = "konfig://<name>") before the state goes out
// over NATS. A file whose source cannot be resolved is dropped with a log
// rather than applied with empty content. Sources need auth mode (the store is
// org-scoped); without it, sourced files are dropped.
func (cp *Controlplane) resolveFileSources(agentId string, state *types.DesiredState) {

	hasSource := false
	for _, file := range state.Files {
		if file.Source != "" {
			hasSource = true
			break
		}
	}
	if !hasSource {
		return
	}

	agent, agentErr := cp.storage.GetAgent(agentId)
	organisationId := uuid.Nil
	if agentErr == nil {
		organisationId = agent.OrganisationId
	}

	var vars map[string]any // built lazily on the first render file
	resolved := make([]types.File, 0, len(state.Files))
	for _, file := range state.Files {
		if file.Source == "" {
			resolved = append(resolved, file)
			continue
		}

		name, ok := strings.CutPrefix(file.Source, "konfig://")
		if !ok {
			slog.Warn("file has unsupported source, dropping", slog.String("file", file.Name), slog.String("source", file.Source))
			continue
		}

		if cp.authDB == nil || organisationId == uuid.Nil {
			slog.Warn("file sources content but the file store needs auth mode, dropping", slog.String("file", file.Name), slog.String("source", file.Source))
			continue
		}

		artifact, err := queries.GetFileByName(cp.authDB, organisationId, name)
		if err != nil {
			slog.Error("file source unresolved, dropping", slog.String("file", file.Name), slog.String("source", file.Source), slog.Any("error", err))
			continue
		}

		// A render file is templated with the agent's variables and inlined: the
		// rendered bytes are not the stored artifact, so it cannot be referenced by
		// the store hash.
		if file.Render {
			if vars == nil {
				vars = cp.templateVars(agent, true)
			}
			rendered, err := renderFileTemplate(artifact.Content, vars)
			if err != nil {
				slog.Error("rendering file template failed, dropping", slog.String("file", file.Name), slog.String("source", file.Source), slog.Any("error", err))
				continue
			}
			file.Content = rendered
			file.Source = ""
			file.Render = false
			resolved = append(resolved, file)
			continue
		}

		// Reference the content by hash so the agent fetches and caches it, and
		// an unchanged converge transfers nothing over the wire.
		file.SourceHash = artifact.Hash
		file.Content = ""
		resolved = append(resolved, file)
	}

	state.Files = resolved
}

// renderFileTemplate renders a store artifact as a Go text/template with the
// agent's variables (facts, agent_id/name, and value). missingkey=error fails
// closed on any unknown key, so a typo never writes a file with a blank where a
// real value belongs, matching the ${...} interpolation rule for inline content.
func renderFileTemplate(content []byte, vars map[string]any) (string, error) {
	tmpl, err := template.New("file").Option("missingkey=error").Parse(string(content))
	if err != nil {
		return "", err
	}
	var out strings.Builder
	if err := tmpl.Execute(&out, vars); err != nil {
		return "", err
	}
	return out.String(), nil
}

// handleArtifactRequest resolves an agent's artifact fetch (over NATS
// request/reply): it authenticates the caller by its org agent token and returns
// the artifact's content scoped to that organisation.
func (cp *Controlplane) handleArtifactRequest(request *types.ArtifactRequest) *types.ArtifactReply {

	if cp.authDB == nil {
		return &types.ArtifactReply{Error: "file store unavailable"}
	}

	organisationId, err := queries.OrganisationByAgentToken(cp.authDB, request.Token)
	if err != nil || organisationId == uuid.Nil {
		return &types.ArtifactReply{Error: "unauthorized"}
	}

	artifact, err := queries.GetFileByHash(cp.authDB, organisationId, request.Hash)
	if err != nil {
		return &types.ArtifactReply{Error: "artifact not found"}
	}

	return &types.ArtifactReply{Content: artifact.Content}
}

// watchRetention prunes task/job/orchestration-run history older than
// retentionDays on an hourly sweep. Enabled only when RETENTION_DAYS > 0.
func (cp *Controlplane) watchRetention() {

	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for range ticker.C {
		cutoff := time.Now().AddDate(0, 0, -cp.retentionDays)
		pruned, err := queries.PruneOldRecords(cp.authDB, cutoff)
		if err != nil {
			slog.Error("retention sweep failed", slog.Any("error", err))
			continue
		}
		if pruned > 0 {
			slog.Info("retention pruned old records", slog.Int64("count", pruned), slog.Int("days", cp.retentionDays))
		}
	}
}

// handleTaskAck marks a dispatched task as running: the agent picked it up and
// started executing. A result that raced ahead of the ack wins: an ack never
// downgrades a terminal status.
func (cp *Controlplane) handleTaskAck(message *types.Message) {

	task, err := cp.storage.GetTask(message.TaskId)
	if err != nil {
		slog.Warn("dropping ack for unknown task", slog.String("task_id", message.TaskId))
		return
	}

	if task.Status != types.TaskStatusPending {
		return
	}

	task.Status = types.TaskStatusRunning
	cp.storage.UpdateTask(task)
}

func (cp *Controlplane) handleTaskResult(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		slog.Warn("dropping task result: malformed payload", slog.String("task_id", message.TaskId))
		return
	}

	task, err := cp.storage.GetTask(message.TaskId)
	if err != nil {
		slog.Warn("task not found", slog.String("task_id", message.TaskId))
		return
	}

	// The result and the error are independent: a converge that fails partially
	// has both, and storing only one used to leave the console a failure with no
	// detail. The status comes from whether there was an error; the report is
	// kept either way.
	if result, ok := payload["result"].(string); ok && result != "" {
		task.Result = cp.scrubSecrets(task.AgentId, result)
	}

	errorMessage, hasError := payload["error"].(string)
	if hasError {
		task.Status = types.TaskStatusFailed
		task.Error = cp.scrubSecrets(task.AgentId, errorMessage)
	} else {
		task.Status = types.TaskStatusCompleted
	}

	// The structured report, scrubbed like the text: a resource's diff can carry
	// a rendered secret exactly as its prose can.
	if report, ok := payload["report"]; ok && report != nil {
		if encoded, err := json.Marshal(report); err == nil {
			task.Report = json.RawMessage(cp.scrubSecrets(task.AgentId, string(encoded)))
		} else {
			slog.Warn("dropping unreadable task report", slog.String("task_id", message.TaskId))
		}
	}

	cp.storage.UpdateTask(task)

	orgId := uuid.Nil
	if agent, err := cp.storage.GetAgent(task.AgentId); err == nil {
		orgId = agent.OrganisationId
	}
	status := string(task.Status)
	if task.JobId != "" {
		cp.emitEvent("job", "returned", task.AgentId, orgId, map[string]interface{}{
			"job_id": task.JobId, "status": status, "result": task.Result, "error": task.Error,
		})
	}
	if task.TaskType == "state" {
		cp.emitEvent("state", "result", task.AgentId, orgId, map[string]interface{}{
			"status": status, "result": task.Result, "error": task.Error,
		})

		// Accumulated as results arrive, so a /metrics scrape never walks the task
		// table. The duration is dispatch to result: the number an operator
		// actually waits on, rather than the agent's own apply time.
		var structured *types.StateReport
		if len(task.Report) > 0 {
			var decoded types.StateReport
			if err := json.Unmarshal(task.Report, &decoded); err == nil {
				structured = &decoded
			}
		}
		cp.metrics.observeConverge(structured, task.Status == types.TaskStatusFailed, time.Since(task.CreatedAt))
	}
}

func (cp *Controlplane) listAgents(w http.ResponseWriter, r *http.Request) {

	agents, err := cp.visibleAgents(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, agents)
}

func (cp *Controlplane) createTask(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	if _, ok := cp.agentInCallerOrg(w, r, agentId); !ok {
		return
	}

	var request struct {
		TaskType string                 `json:"task_type"`
		Payload  map[string]interface{} `json:"payload"`
	}

	err := json.NewDecoder(r.Body).Decode(&request)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	task, err := cp.dispatchTask(agentId, "", request.TaskType, request.Payload)
	if err != nil {
		http.Error(w, "failed to dispatch task", http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, task)
}

func (cp *Controlplane) applyConfig(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditAgentApply, agentId) {
		return
	}

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	document, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// The template context is the agent's own facts, overlaid with any
	// operator-supplied vars passed as a JSON object in the ?vars= query
	// parameter (value-style); operator vars win on a name clash.
	templateVars := cp.templateVars(agent, true)

	operatorVars, err := parseOperatorVars(r.URL.Query().Get("vars"))
	if err != nil {
		http.Error(w, "invalid vars parameter: "+err.Error(), http.StatusBadRequest)
		return
	}
	for key, value := range operatorVars {
		templateVars[key] = value
	}

	state, err := config.Parse(document, templateVars)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	err = cp.storage.SetDesiredState(agentId, state)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// A manual apply pushes new config: send only the changed requisite closure.
	tasks := cp.dispatchDesiredState(agentId, state, dispatchPartial, "")

	// An apply is config arriving outside the git path, so it is exactly the kind
	// of out-of-band change an operator later needs to account for. The document
	// itself is not stored - it can carry a rendered secret - only its shape.
	cp.auditor().Request(r, types.AuditAgentApply, agentId, types.AuditSuccess,
		map[string]interface{}{"bytes": len(document), "tasks": len(tasks)})

	handlers.JSON(w, http.StatusOK, tasks)
}

// parseOperatorVars decodes the optional ?vars= query parameter (a JSON object)
// into a template variable map. An empty value yields no variables.
func parseOperatorVars(raw string) (map[string]any, error) {

	if raw == "" {
		return nil, nil
	}

	var vars map[string]any
	err := json.Unmarshal([]byte(raw), &vars)
	if err != nil {
		return nil, err
	}

	return vars, nil
}

func (cp *Controlplane) getAgent(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	handlers.JSON(w, http.StatusOK, agent)
}

func (cp *Controlplane) deleteAgent(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditAgentDelete, agentId) {
		return
	}

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}
	orgId := agent.OrganisationId

	err := cp.storage.DeleteAgent(agentId)
	if err != nil {
		cp.auditor().Request(r, types.AuditAgentDelete, agentId, types.AuditFailure,
			map[string]interface{}{"error": err.Error()})
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	cp.forgetLastDispatched(agentId)
	cp.emitEvent("agent", "deregistered", agentId, orgId, nil)
	cp.auditor().Request(r, types.AuditAgentDelete, agentId, types.AuditSuccess, nil)

	w.WriteHeader(http.StatusNoContent)
}

// getSealingKey returns the organisation's public sealing key (base64),
// generating the keypair on first request. `konfig seal` fetches it to encrypt
// a secret into an ENC[...] value committed to the config repo.
func (cp *Controlplane) getSealingKey(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	if cp.masterKey == nil {
		http.Error(w, "secrets are not enabled on this controlplane (set KONFIG_MASTER_KEY)", http.StatusNotImplemented)
		return
	}

	public, err := queries.EnsureOrgKeypair(cp.authDB, organisationId, cp.masterKey)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, map[string]string{
		"public_key": base64.StdEncoding.EncodeToString(public),
	})
}

func (cp *Controlplane) getAgentState(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	// The effective state the agent converges to: matched profiles merged with
	// the per-agent override, not just the manually-applied layer. Deriving the
	// merged state and its attribution from the same layers keeps them in sync.
	// reveal=false: the API returns sealed ENC[...] markers, never plaintext.
	sources := cp.orderedStates(agent, false)
	state := mergeStates(sources)

	// The client expects arrays, so serialise empty (nil) resource lists as [].
	if state.Files == nil {
		state.Files = []types.File{}
	}
	if state.Packages == nil {
		state.Packages = []types.Package{}
	}
	if state.Services == nil {
		state.Services = []types.Service{}
	}
	if state.Commands == nil {
		state.Commands = []types.Command{}
	}
	if state.Users == nil {
		state.Users = []types.UserAccount{}
	}
	if state.Groups == nil {
		state.Groups = []types.Group{}
	}
	if state.Crons == nil {
		state.Crons = []types.Cron{}
	}
	if state.Gits == nil {
		state.Gits = []types.Git{}
	}
	if state.Archives == nil {
		state.Archives = []types.Archive{}
	}
	if state.Sysctls == nil {
		state.Sysctls = []types.Sysctl{}
	}
	if state.Mounts == nil {
		state.Mounts = []types.Mount{}
	}
	if state.KernelModules == nil {
		state.KernelModules = []types.KernelModule{}
	}
	if state.Lines == nil {
		state.Lines = []types.LineInFile{}
	}
	if state.Blocks == nil {
		state.Blocks = []types.BlockInFile{}
	}

	provenance := stateProvenance(sources)

	// Join in the outcome of the last converge, per resource, so the UI can show
	// what actually applied and what did not, not just what should be.
	outcomes, convergedAt := cp.latestConvergeOutcomes(agentId, provenance)

	// Emit the merged state plus a resource-id → source map so the UI can show
	// where each resource comes from. `sources` is always an object, never null.
	response := struct {
		types.DesiredState
		Sources     map[string]types.ResourceSource `json:"sources"`
		Outcomes    map[string]string               `json:"outcomes"`
		ConvergedAt *time.Time                      `json:"converged_at,omitempty"`
	}{DesiredState: state, Sources: provenance, Outcomes: outcomes, ConvergedAt: convergedAt}

	handlers.JSON(w, http.StatusOK, response)
}

// latestConvergeOutcomes reads an agent's most recent state task and maps each
// resource id to the outcome of that converge: applied, unchanged, failed, or
// skipped. It returns an empty map (and nil time) when the agent has not
// converged yet. Only ids in known are kept, so the report's summary and beacon
// lines are ignored.
func (cp *Controlplane) latestConvergeOutcomes(agentId string, known map[string]types.ResourceSource) (map[string]string, *time.Time) {

	tasks, err := cp.storage.RecentStateTasks(agentId, stateTaskWindow)
	if err != nil {
		return map[string]string{}, nil
	}

	newest, counted, _ := latestConverge(tasks)
	if newest == nil {
		return map[string]string{}, nil
	}
	convergedAt := newest.CreatedAt

	// Same reasoning as the fleet summary: a fast-path converge carries no
	// per-resource lines because the agent found the state it received identical
	// to the one it last converged clean. Every resource in that state is
	// therefore unchanged, which is a great deal more useful to show than the
	// empty state tab this used to render.
	if counted == nil {
		outcomes := make(map[string]string, len(known))
		for id := range known {
			outcomes[id] = "unchanged"
		}
		return outcomes, &convergedAt
	}

	return parseConvergeOutcomes(stateTaskReport(counted), known), &convergedAt
}

// stateTaskReport is the per-resource report a state task carries: in Result on
// success, in Error when the converge failed.
func stateTaskReport(task *types.Task) string {
	if task.Result != "" {
		return task.Result
	}
	return task.Error
}

// stateTaskWindow is how many recent converges per agent are read when looking
// for the last one that did work. Only dry runs and reconnect fast-path no-ops
// are skipped, and neither runs in a long streak (the 5-minute drift check is
// never fast), so the answer is almost always the first row; the window is the
// bound that keeps this from degenerating into "read the whole task history".
const stateTaskWindow = 10

// latestConverge picks two things out of a window of one agent's state tasks
// (newest first): the most recent converge of any kind, which is when the agent
// last confirmed its state, and the most recent one that reported per-resource
// lines, which is where the counts come from.
//
// They are usually different tasks, and treating them as one is what made a
// healthy fleet read as "not converged". A reconnect or heartbeat re-dispatch of
// a state the agent already converged clean takes the fast path: it hashes the
// state, finds it identical, skips the check pass, and reports "no-op" with no
// resource lines. On an idle fleet those are almost every converge, so a window
// of ten could hold nothing else, the old helper returned nil, and the console
// had no summary to show for an agent that was converging perfectly every ten
// seconds.
//
// A dry run is skipped entirely: `konfig test` reports what *would* change, and
// counting it would describe a fleet nobody applied.
func latestConverge(tasks []*types.Task) (newest *types.Task, counted *types.Task, tally convergeTally) {

	for _, task := range tasks { // newest first
		if task.TaskType != "state" {
			continue
		}
		if test, _ := task.Payload["test"].(bool); test {
			continue
		}

		if newest == nil {
			newest = task
		}

		if found := convergeCounts(stateTaskReport(task)); found.total() > 0 {
			return newest, task, found
		}
	}

	return newest, nil, convergeTally{}
}

// convergeTally is one converge report counted by outcome. changed and managed
// are both "in the desired state", but they answer different questions: managed
// means the host already matched and this run did nothing to it, which is what
// lets a console say "unchanged" instead of claiming work it did not do.
type convergeTally struct {
	changed    int
	managed    int
	notApplied int
}

// applied is the resource count in the desired state, however it got there.
func (t convergeTally) applied() int { return t.changed + t.managed }

// total is the resource lines the report carried at all; zero means this was not
// a real converge (a fast-path no-op, a command's output).
func (t convergeTally) total() int { return t.applied() + t.notApplied }

// convergeCounts tallies a converge report by outcome, ignoring the summary and
// note lines. The grammar is the one parseConvergeOutcomes reads: "unchanged" is
// the literal verdict for a resource already in its desired state, "failed" and
// "skipped" open a problem, and anything else is a resource this run acted on.
func convergeCounts(report string) convergeTally {
	tally := convergeTally{}
	for _, line := range strings.Split(report, "\n") {
		idx := strings.Index(line, ": ")
		if idx == -1 {
			continue
		}
		id := line[:idx]
		if !strings.Contains(id, ".") {
			continue
		}
		rest := line[idx+2:]
		switch {
		case strings.HasPrefix(rest, "failed"), strings.HasPrefix(rest, "skipped"):
			tally.notApplied++
		case strings.HasPrefix(rest, "unchanged"):
			tally.managed++
		default:
			tally.changed++
		}
	}
	return tally
}

// agentsConvergeSummary returns each agent's resource counts from its last real
// converge, split into changed, already-managed, and not-applied, so the fleet
// list and overview can show at a glance how much of each agent is in its
// desired state and whether the last run actually did anything.
//
// One bounded query for the whole fleet: this used to read each agent's whole
// task history separately, so a dashboard load was N reads of N histories.
func (cp *Controlplane) agentsConvergeSummary(w http.ResponseWriter, r *http.Request) {

	tasks, err := cp.storage.RecentStateTasks("", stateTaskWindow)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// The window is read across the deployment in one query (see phase 15's
	// lateral join), so the tenant filter is applied here rather than pushed into
	// the storage layer: without it the summary handed back other organisations'
	// agent ids with their converge counts.
	visible, enforce, err := cp.visibleAgentIds(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// Grouped in arrival order, so each agent's window stays newest-first.
	windows := map[string][]*types.Task{}
	for _, task := range tasks {
		if enforce && !visible[task.AgentId] {
			continue
		}
		windows[task.AgentId] = append(windows[task.AgentId], task)
	}

	// changed and managed are reported separately rather than as one "applied":
	// on a steady fleet every converge is all-managed, and a console that only
	// knows the sum has to describe a run that did nothing as work.
	type summary struct {
		Changed     int        `json:"changed"`
		Managed     int        `json:"managed"`
		NotApplied  int        `json:"not_applied"`
		ConvergedAt *time.Time `json:"converged_at"`
	}
	out := map[string]summary{}
	for agentId, window := range windows {
		newest, counted, tally := latestConverge(window)
		if newest == nil {
			continue
		}

		// A fast-path converge reports no resource lines, so the counts come from
		// the state konfig last dispatched to this agent: the fast path is only
		// taken when the agent hashed that exact state and found it already
		// applied, which makes every resource in it managed. Without this an idle
		// fleet reported "not converged" while converging every ten seconds.
		if counted == nil {
			if dispatched, ok := cp.getLastDispatched(agentId); ok {
				tally.managed = len(dispatched.ResourceIds())
			}
		}

		// The time comes from the newest converge of any kind, since that is when
		// the agent last confirmed its state; the counts come from the newest one
		// that reported any, since a no-op has none to give.
		convergedAt := newest.CreatedAt
		out[agentId] = summary{
			Changed:     tally.changed,
			Managed:     tally.managed,
			NotApplied:  tally.notApplied,
			ConvergedAt: &convergedAt,
		}
	}

	handlers.JSON(w, http.StatusOK, out)
}

// parseConvergeOutcomes classifies each resource line of a converge report into
// applied / unchanged / failed / skipped. The report grammar is "<id>: <rest>"
// per resource, so unchanged always renders as the literal "unchanged", failures
// as "failed (...)", and skips as "skipped (...)"; anything else changed.
func parseConvergeOutcomes(report string, known map[string]types.ResourceSource) map[string]string {

	outcomes := map[string]string{}
	for _, line := range strings.Split(report, "\n") {
		id, rest, ok := strings.Cut(line, ": ")
		if !ok {
			continue
		}
		id = strings.TrimSpace(id)
		if _, isResource := known[id]; !isResource {
			continue
		}
		switch {
		case strings.HasPrefix(rest, "failed"):
			outcomes[id] = "failed"
		case strings.HasPrefix(rest, "skipped"):
			outcomes[id] = "skipped"
		case rest == "unchanged" || strings.HasPrefix(rest, "unchanged "):
			outcomes[id] = "unchanged"
		default:
			outcomes[id] = "applied"
		}
	}
	return outcomes
}

// testAgent dispatches a dry-run of the agent's current effective desired state:
// the agent reports what would change without writing anything. The report
// arrives on the returned task, which the caller polls like any other.
func (cp *Controlplane) testAgent(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	state := cp.computeDesiredState(agent)

	task, err := cp.dispatchStateRun(agentId, "", state, true, false)
	if err != nil {
		http.Error(w, "failed to dispatch test run", http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, task)
}

// getAgentProfiles returns the profiles whose selector currently matches the
// agent, in priority order.
func (cp *Controlplane) getAgentProfiles(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	matched := []types.Profile{}

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	if cp.authDB != nil && agent.OrganisationId != uuid.Nil {
		profiles, err := cp.cachedProfiles(agent.OrganisationId)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		for _, profile := range profiles {
			if targeting.Matches(agent.Facts, profile.Selector) {
				matched = append(matched, profile)
			}
		}
	}

	handlers.JSON(w, http.StatusOK, matched)
}

// listTeamAgents returns the agents attached to a team, so the teams page can
// show (and link to) them, the reverse of assigning teams on the agent page.
func (cp *Controlplane) listTeamAgents(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	teamId, err := uuid.Parse(mux.Vars(r)["team_id"])
	if err != nil {
		http.Error(w, "invalid team id", http.StatusBadRequest)
		return
	}

	ids, err := queries.ListTeamAgentIds(cp.authDB, teamId, organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	agents := []*types.Agent{}
	for _, id := range ids {
		agent, err := cp.storage.GetAgent(id)
		if err == nil {
			agents = append(agents, agent)
		}
	}

	handlers.JSON(w, http.StatusOK, agents)
}

// convergeProfile reconverges every online agent in the caller's organisation
// that the profile currently matches, so a just-edited profile takes effect
// immediately rather than at the next drift tick.
func (cp *Controlplane) convergeProfile(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	profileId, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid profile id", http.StatusBadRequest)
		return
	}

	// The role gate phase 11 put on the other write paths, which this one was
	// missed from: a profile converge pushes configuration to every online agent
	// the profile matches, so it is a fleet-wide change and a manager's to make.
	// A `member` could previously converge a whole tier while being refused a
	// file-store upload.
	if !cp.auditor().RequireManager(w, r, types.AuditProfileConverge, profileId.String()) {
		return
	}

	profile, err := queries.GetProfile(cp.authDB, profileId, organisationId)
	if err != nil {
		http.Error(w, "profile not found", http.StatusNotFound)
		return
	}

	agents, err := cp.storage.ListAgents()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	converged := 0
	for _, agent := range agents {
		if agent.OrganisationId != organisationId {
			continue
		}
		if agent.Status != types.AgentStatusOnline {
			continue
		}
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		// A profile converge propagates a config change: send only the changed
		// requisite closure. The drift check (full) remains the drift backstop.
		cp.converge(agent.Id, dispatchPartial)
		converged++
	}

	cp.auditor().Request(r, types.AuditProfileConverge, profile.Name, types.AuditSuccess,
		map[string]interface{}{"profile_id": profileId.String(), "converged": converged})

	handlers.JSON(w, http.StatusOK, map[string]int{"converged": converged})
}

// testProfile dispatches a dry-run to every online agent the profile matches,
// returning the created tasks keyed by agent so the caller can poll each report.
func (cp *Controlplane) testProfile(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	profileId, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid profile id", http.StatusBadRequest)
		return
	}

	profile, err := queries.GetProfile(cp.authDB, profileId, organisationId)
	if err != nil {
		http.Error(w, "profile not found", http.StatusNotFound)
		return
	}

	agents, err := cp.storage.ListAgents()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	previews := map[string]string{}
	for _, agent := range agents {
		if agent.OrganisationId != organisationId || agent.Status != types.AgentStatusOnline {
			continue
		}
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		state := cp.computeDesiredState(agent)

		task, err := cp.dispatchStateRun(agent.Id, "", state, true, false)
		if err != nil {
			slog.Error("failed to dispatch test run to agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
			continue
		}
		previews[agent.Id] = task.Id
	}

	handlers.JSON(w, http.StatusOK, previews)
}

// listLatestStateTasks returns the most recent converge (state) task per agent,
// letting the dashboard roll up fleet convergence health in one request.
func (cp *Controlplane) listLatestStateTasks(w http.ResponseWriter, r *http.Request) {

	tasks, err := cp.storage.LatestStateTasks()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	visible, enforce, err := cp.visibleAgentIds(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if enforce {
		mine := make([]*types.Task, 0, len(tasks))
		for _, task := range tasks {
			if visible[task.AgentId] {
				mine = append(mine, task)
			}
		}
		tasks = mine
	}

	handlers.JSON(w, http.StatusOK, tasks)
}

func (cp *Controlplane) listAgentTasks(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	if _, ok := cp.agentInCallerOrg(w, r, agentId); !ok {
		return
	}

	// Paged rather than truncated: ?page= and ?limit=, and the envelope carries
	// the total, so "the newest 500 of 9,000" is distinguishable from "all 47".
	paging := handlers.ParsePagination(r, storage.MaxTasksByAgent, storage.MaxTasksByAgent)

	tasks, total, err := cp.storage.ListTasksByAgent(agentId, paging.Limit, paging.Offset())
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, handlers.Paged(tasks, total, paging))
}

// dispatchTask stores a new task and publishes it to the agent; the task is
// marked failed immediately when publishing does not succeed. jobId, when
// non-empty, links the task to a fleet job.
func (cp *Controlplane) dispatchTask(agentId, jobId, taskType string, payload map[string]interface{}) (*types.Task, error) {

	// pending means dispatched; the agent's start ack flips it to running.
	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   agentId,
		JobId:     jobId,
		TaskType:  taskType,
		Payload:   payload,
		Status:    types.TaskStatusPending,
		CreatedAt: time.Now(),
	}

	cp.storage.CreateTask(task)

	message := &types.Message{
		Type:      types.MessageTypeTask,
		AgentId:   agentId,
		TaskId:    task.Id,
		Payload:   task,
		Timestamp: time.Now(),
	}

	err := cp.messageBus.PublishToAgent(agentId, message)
	// A publish that fails produces no converge and therefore no converge
	// outcome: without its own counter the work simply never appears anywhere.
	cp.metrics.observeDispatch(taskType, err)
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = err.Error()
		cp.storage.UpdateTask(task)
		return nil, err
	}

	return task, nil
}

func (cp *Controlplane) getTask(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	taskId := vars["id"]

	task, err := cp.storage.GetTask(taskId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	// A task's tenant is its target's: the result and payload it carries are that
	// host's rendered state, so it is exactly as sensitive as the state route.
	if !cp.taskInCallerOrg(w, r, task) {
		return
	}

	handlers.JSON(w, http.StatusOK, task)
}

// resolveFunction maps a fleet execution function and its args onto an existing
// agent task type and payload, reusing the agent's resource code. The function
// names match the vocabulary the UI uses (command, package, service, converge).
// "converge" is not handled here: it re-runs the agent's own computed desired
// state, so the run handler special-cases it.
func resolveFunction(function string, args map[string]interface{}) (string, map[string]interface{}, error) {

	switch function {
	case "ping":
		return "ping", map[string]interface{}{}, nil

	case "command":
		command, _ := args["command"].(string)
		if command == "" {
			return "", nil, fmt.Errorf("command requires a command argument")
		}
		return "shell", map[string]interface{}{"command": command}, nil

	case "query":
		// The one read-only function: it answers a question and changes nothing,
		// which is why it is the only one a `member` can run (see requireManager's
		// call site on /run - a query is a read of the fleet, not a change to it).
		kind, _ := args["query"].(string)
		if kind == "" {
			return "", nil, fmt.Errorf("query requires a query argument (disk, memory, load, uptime, interfaces)")
		}
		payload := map[string]interface{}{"query": kind}
		if path, ok := args["path"].(string); ok && path != "" {
			payload["path"] = path
		}
		return "query", payload, nil

	case "package":
		name, _ := args["name"].(string)
		if name == "" {
			return "", nil, fmt.Errorf("package requires a name argument")
		}
		ensure, _ := args["ensure"].(string)
		if ensure == "" {
			ensure = "present"
		}
		return "package", map[string]interface{}{"name": name, "ensure": ensure}, nil

	case "service":
		name, _ := args["name"].(string)
		if name == "" {
			return "", nil, fmt.Errorf("service requires a name argument")
		}
		ensure, _ := args["ensure"].(string)
		if ensure == "" {
			ensure = "running"
		}
		return "service", map[string]interface{}{"name": name, "ensure": ensure}, nil

	case "file":
		path, _ := args["path"].(string)
		if path == "" {
			return "", nil, fmt.Errorf("file requires a path argument")
		}
		return "file_read", map[string]interface{}{"path": path}, nil

	default:
		return "", nil, fmt.Errorf("unknown function %q", function)
	}
}

// prepareJob resolves a selector to matching agents (scoped to the org when auth
// is on), creates a job, records offline agents as failed up front, and returns
// the job, the online agents, a dispatch closure, and the batch size. Both the
// /run handler and the orchestration engine build on it, so a step and a manual
// run fan out through exactly the same path.
func (cp *Controlplane) prepareJob(organisationId uuid.UUID, selector types.Selector, agentIds []string, function string, args map[string]interface{}, batch string, trigger string) (*types.Job, []*types.Agent, func(*types.Agent) (string, error), int, error) {

	converge := function == "converge"

	var taskType string
	var payload map[string]interface{}
	if !converge {
		resolvedType, resolvedPayload, err := resolveFunction(function, args)
		if err != nil {
			return nil, nil, nil, 0, err
		}
		taskType, payload = resolvedType, resolvedPayload
	}

	agents, err := cp.storage.ListAgents()
	if err != nil {
		return nil, nil, nil, 0, err
	}

	// Split matching agents into online (dispatch) and offline (reported as
	// unreachable). The target count is fixed here so the job's completion is
	// judged against every matched agent, not just the tasks dispatched so far.
	// An explicit id list narrows the match rather than replacing it, so
	// --agent and --fact compose: naming three hosts and a role targets the
	// intersection, never a wider set than either alone.
	named := map[string]bool{}
	for _, id := range agentIds {
		named[id] = true
	}

	online := []*types.Agent{}
	offlineAgents := []*types.Agent{}
	for _, agent := range agents {
		if cp.authDB != nil && agent.OrganisationId != organisationId {
			continue
		}
		if len(named) > 0 && !named[agent.Id] {
			continue
		}
		if !targeting.Matches(agent.Facts, selector) {
			continue
		}
		if agent.Status == types.AgentStatusOnline {
			online = append(online, agent)
		} else {
			offlineAgents = append(offlineAgents, agent)
		}
	}

	batchSize, err := parseBatch(batch, len(online))
	if err != nil {
		return nil, nil, nil, 0, err
	}

	// Agentless hosts (ssh inventory) participate in remote execution: the same
	// selector matches them, and ping/command run over SSH. Other functions
	// need the on-host converge code (a later slice), so they stay agent-only.
	sshHosts := cp.matchingSSHHosts(organisationId, selector, function)

	job := &types.Job{
		Id:             uuid.New().String(),
		OrganisationId: organisationId,
		Trigger:        trigger,
		Function:       function,
		Args:           args,
		Targets:        len(online) + len(offlineAgents) + len(sshHosts),
		CreatedAt:      time.Now(),
	}
	if err := cp.storage.CreateJob(job); err != nil {
		return nil, nil, nil, 0, err
	}
	cp.metrics.observeJob(function, job.Targets)

	for _, host := range sshHosts {
		if function == "converge" {
			go cp.convergeSSHHost(host, job.Id, organisationId)
		} else {
			go cp.runSSHHost(host, job.Id, organisationId, function, args)
		}
	}

	// Record an offline agent's failure up front so the job reports it without
	// waiting on an agent that will never answer.
	offlineTaskType := "state"
	if !converge {
		offlineTaskType = taskType
	}
	for _, agent := range offlineAgents {
		cp.recordOfflineTask(agent.Id, job.Id, offlineTaskType)
		cp.emitEvent("job", "returned", agent.Id, agent.OrganisationId, map[string]interface{}{
			"job_id": job.Id, "status": string(types.TaskStatusFailed), "error": "agent offline",
		})
	}

	dispatch := func(agent *types.Agent) (string, error) {
		if converge {
			task, err := cp.dispatchStateRun(agent.Id, job.Id, cp.computeDesiredState(agent), false, false)
			if err != nil {
				return "", err
			}
			return task.Id, nil
		}
		task, err := cp.dispatchTask(agent.Id, job.Id, taskType, payload)
		if err != nil {
			return "", err
		}
		return task.Id, nil
	}

	return job, online, dispatch, batchSize, nil
}

// sshRunnable reports whether a function can run over SSH. ping and command are
// pure remote execution; converge copies the applier binary to the host and runs
// it there. The declarative single-resource functions still route through a
// converge, so they are not listed here.
func sshRunnable(function string) bool {
	return function == "ping" || function == "command" || function == "converge"
}

// matchingSSHHosts returns the org's ssh inventory hosts whose facts match the
// selector, but only when the function is SSH-runnable and SSH is configured.
// Otherwise it returns nothing, so ssh hosts silently sit out functions they
// cannot serve rather than reporting spurious failures.
func (cp *Controlplane) matchingSSHHosts(organisationId uuid.UUID, selector types.Selector, function string) []types.SSHHost {

	if cp.authDB == nil || organisationId == uuid.Nil || !sshRunnable(function) || !cp.sshConfig.Enabled() {
		return nil
	}

	// Converge needs the applier binary to copy to the host; without it, ssh
	// hosts sit out a converge rather than failing it.
	if function == "converge" && cp.applierBinaryPath == "" {
		return nil
	}

	hosts, err := queries.ListSSHHosts(cp.authDB, organisationId)
	if err != nil {
		slog.Error("listing ssh hosts for run failed", slog.Any("error", err))
		return nil
	}

	matched := []types.SSHHost{}
	for _, host := range hosts {
		if targeting.Matches(host.Facts, selector) {
			matched = append(matched, host)
		}
	}
	return matched
}

// runSSHHost executes an SSH-runnable function on one inventory host and records
// the outcome as a task under the job, so agentless and agent results aggregate
// identically. The task's agent id is "ssh:<name>" so the two transports are
// distinguishable in a job report.
func (cp *Controlplane) runSSHHost(host types.SSHHost, jobId string, organisationId uuid.UUID, function string, args map[string]interface{}) {

	command := "true" // ping: a no-op that succeeds when the connection does.
	taskType := "ping"
	if function == "command" {
		command, _ = args["command"].(string)
		taskType = "shell"
	}

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   "ssh:" + host.Name,
		JobId:     jobId,
		TaskType:  taskType,
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	cp.storage.CreateTask(task)

	output, err := sshexec.Run(cp.sshConfig, host, command)
	task.Result = strings.TrimRight(output, "\n")
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = err.Error()
	} else {
		task.Status = types.TaskStatusCompleted
	}
	cp.storage.UpdateTask(task)

	cp.emitEvent("job", "returned", task.AgentId, organisationId, map[string]interface{}{
		"job_id": jobId, "status": string(task.Status), "error": task.Error,
	})
}

// Where the applier binary and the pushed state live on an ssh_host. The applier
// needs root to converge system state, so the ssh user is root or equivalent and
// can write here.
const (
	remoteApplierPath = "/opt/konfig/konfig-agent"
	remoteStatePath   = "/opt/konfig/state.json"
)

// convergeSSHHost converges one inventory host by copying the applier binary and
// the host's rendered desired state over SSH and running the applier there. The
// outcome records as a "state" task under the job (agent id "ssh:<name>"), so an
// agentless converge aggregates identically to an agent's.
func (cp *Controlplane) convergeSSHHost(host types.SSHHost, jobId string, organisationId uuid.UUID) {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   "ssh:" + host.Name,
		JobId:     jobId,
		TaskType:  "state",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	cp.storage.CreateTask(task)

	result, err := cp.runSSHConverge(host, organisationId)
	task.Result = cp.scrubSecrets(task.AgentId, strings.TrimRight(result, "\n"))
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = cp.scrubSecrets(task.AgentId, err.Error())
	} else {
		task.Status = types.TaskStatusCompleted
	}
	cp.storage.UpdateTask(task)

	cp.emitEvent("job", "returned", task.AgentId, organisationId, map[string]interface{}{
		"job_id": jobId, "status": string(task.Status), "error": task.Error,
	})
}

// runSSHConverge dials the host, gathers its facts to refine targeting, renders
// its desired state, and applies it with the pushed applier over a single
// connection.
func (cp *Controlplane) runSSHConverge(host types.SSHHost, organisationId uuid.UUID) (string, error) {

	client, err := sshexec.Dial(cp.sshConfig, host)
	if err != nil {
		return "", err
	}
	defer client.Close()

	if err := cp.ensureApplier(client); err != nil {
		return "", err
	}

	// Facts on first connect: the host's reported os/arch/distro refine the
	// operator-declared facts (which carry role/environment), so the same
	// selectors that target agents target this host on what it actually is.
	facts := host.Facts
	if reported, err := client.Run(remoteApplierPath + " facts"); err == nil {
		facts = mergeFacts(host.Facts, reported)
	} else {
		slog.Error("ssh converge gathering facts failed, using declared facts", slog.String("host", host.Name), slog.Any("error", err))
	}

	target := &types.Agent{Id: "ssh:" + host.Name, Name: host.Name, Facts: facts, OrganisationId: organisationId}
	state := cp.computeDesiredState(target)
	cp.inlineFileSources(organisationId, &state)

	payload, err := json.Marshal(map[string]interface{}{"state": state, "test": false})
	if err != nil {
		return "", err
	}
	if err := client.PushFile(remoteStatePath, payload, "0600"); err != nil {
		return "", err
	}

	return client.Run(fmt.Sprintf("%s apply %s", remoteApplierPath, remoteStatePath))
}

// ensureApplier copies the applier binary to the host, skipping the copy when
// the host already holds this exact build (a sha marker beside it), so a repeat
// converge does not resend the binary.
func (cp *Controlplane) ensureApplier(client *sshexec.Client) error {

	binary, err := os.ReadFile(cp.applierBinaryPath)
	if err != nil {
		return fmt.Errorf("applier binary unavailable (%s): %w", cp.applierBinaryPath, err)
	}
	digest := sha256.Sum256(binary)
	sum := hex.EncodeToString(digest[:])

	if _, err := client.Run("mkdir -p /opt/konfig"); err != nil {
		return fmt.Errorf("preparing /opt/konfig: %w", err)
	}

	if current, err := client.Run("cat " + remoteApplierPath + ".sha 2>/dev/null"); err == nil && strings.TrimSpace(current) == sum {
		return nil
	}

	if err := client.PushFile(remoteApplierPath, binary, "0755"); err != nil {
		return err
	}
	return client.PushFile(remoteApplierPath+".sha", []byte(sum+"\n"), "0644")
}

// mergeFacts overlays the host's reported facts (JSON from the applier's facts
// mode) onto the operator-declared facts, so built-in facts the host reports win
// while declared role/environment facts remain.
func mergeFacts(declared map[string]string, reportedJSON string) map[string]string {
	merged := map[string]string{}
	for key, value := range declared {
		merged[key] = value
	}
	var reported map[string]string
	if err := json.Unmarshal([]byte(reportedJSON), &reported); err == nil {
		for key, value := range reported {
			merged[key] = value
		}
	}
	return merged
}

// inlineFileSources replaces each konfig:// file source with the artifact's
// actual content, since an ssh_host has no NATS connection to fetch it by hash.
// A source that cannot be resolved drops the file (logged) rather than applying
// empty content.
func (cp *Controlplane) inlineFileSources(organisationId uuid.UUID, state *types.DesiredState) {

	resolved := make([]types.File, 0, len(state.Files))
	for _, file := range state.Files {
		if file.Source == "" {
			resolved = append(resolved, file)
			continue
		}
		name, ok := strings.CutPrefix(file.Source, "konfig://")
		if !ok {
			slog.Warn("file has unsupported source, dropping", slog.String("file", file.Name), slog.String("source", file.Source))
			continue
		}
		artifact, err := queries.GetFileByName(cp.authDB, organisationId, name)
		if err != nil {
			slog.Error("file source unresolved, dropping", slog.String("file", file.Name), slog.String("source", file.Source), slog.Any("error", err))
			continue
		}
		file.Content = string(artifact.Content)
		file.Source = ""
		file.SourceHash = ""
		resolved = append(resolved, file)
	}
	state.Files = resolved
}

// run fans a function out over NATS to every online agent whose facts match the
// selector, recording the dispatch as a job so results can be aggregated. When
// authentication is on the fan-out is scoped to the caller's organisation.
func (cp *Controlplane) run(w http.ResponseWriter, r *http.Request) {

	// Authorised before the body is read: a member's fleet-wide command is
	// rejected without konfig parsing what they asked for.
	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, "fleet") {
		return
	}

	var request struct {
		Selector types.Selector `json:"selector"`
		// Agents narrows the fan-out to these ids, on top of the selector. The
		// selector language matches facts, so "these three hosts" was previously
		// inexpressible without a fact that happened to single them out.
		Agents   []string               `json:"agents"`
		Function string                 `json:"function"`
		Args     map[string]interface{} `json:"args"`
		Batch    string                 `json:"batch"`
	}

	err := json.NewDecoder(r.Body).Decode(&request)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	organisationId := uuid.Nil
	if cp.authDB != nil {
		organisationId = middlewares.GetOrganisationIdentifier(r.Context())
	}

	job, online, dispatch, batchSize, err := cp.prepareJob(organisationId, request.Selector, request.Agents, request.Function, request.Args, request.Batch, "")
	if err != nil {
		// A rejected fan-out is worth recording too: an attempt to run something
		// against the fleet is the interesting event, not only a successful one.
		cp.auditor().Request(r, audit.ActionFor(request.Function), audit.SelectorSummary(request.Selector),
			types.AuditFailure, map[string]interface{}{"function": request.Function, "error": err.Error()})
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	dispatched := make([]string, 0, len(online))
	for _, agent := range online {
		dispatched = append(dispatched, agent.Id)
	}

	// Recorded before dispatch, so a fan-out that kills the controlplane mid-wave
	// still leaves a record that it was asked for. The arguments are deliberately
	// not stored: a command line can carry a secret, and the log is readable by
	// anyone who can read the organisation.
	cp.auditor().Request(r, audit.ActionFor(request.Function), audit.SelectorSummary(request.Selector),
		types.AuditSuccess, map[string]interface{}{
			"function": request.Function,
			"job_id":   job.Id,
			"targets":  job.Targets,
			"online":   len(online),
			"batch":    batchSize,
		})

	if batchSize == 0 {
		for _, agent := range online {
			if _, err := dispatch(agent); err != nil {
				slog.Error("failed to dispatch job to agent", slog.String("job_id", job.Id), slog.String("agent_id", agent.Id), slog.Any("error", err))
			}
		}
	} else {
		// Rolling fan-out: dispatch a wave, wait for it to return, then the next.
		// Runs in the background so the request returns the job immediately.
		go cp.runBatched(job.Id, online, batchSize, dispatch)
	}

	handlers.JSON(w, http.StatusOK, map[string]interface{}{
		"job":     job,
		"agents":  dispatched,
		"offline": job.Targets - len(online),
		"batch":   batchSize,
	})
}

// recordOfflineTask stores a failed task for an offline agent so a fleet job
// reports it as unreachable rather than silently omitting it. The task is not
// published: the agent is not listening.
func (cp *Controlplane) recordOfflineTask(agentId, jobId, taskType string) {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   agentId,
		JobId:     jobId,
		TaskType:  taskType,
		Status:    types.TaskStatusFailed,
		Error:     "agent offline",
		CreatedAt: time.Now(),
	}
	cp.storage.CreateTask(task)
}

// parseBatch turns a batch spec into a wave size. "" means no batching (dispatch
// all at once). "N" is a fixed count; "N%" is a percentage of the target count,
// rounded down but never below one.
func parseBatch(spec string, total int) (int, error) {

	if spec == "" {
		return 0, nil
	}

	if strings.HasSuffix(spec, "%") {
		percent, err := strconv.Atoi(strings.TrimSuffix(spec, "%"))
		if err != nil || percent <= 0 {
			return 0, fmt.Errorf("invalid batch percentage %q", spec)
		}
		size := total * percent / 100
		if size < 1 {
			size = 1
		}
		return size, nil
	}

	size, err := strconv.Atoi(spec)
	if err != nil || size <= 0 {
		return 0, fmt.Errorf("invalid batch size %q", spec)
	}
	return size, nil
}

// runBatched dispatches agents in waves of the given size, waiting for each
// wave's tasks to return (or time out) before starting the next.
func (cp *Controlplane) runBatched(jobId string, agents []*types.Agent, size int, dispatch func(*types.Agent) (string, error)) {

	// Deferred, so the early return on cancellation clears it too: otherwise a
	// cancelled id stays in the map for the life of the process, which is a slow
	// leak and, worse, a stale "cancelled" for anything that reads it later.
	defer cp.forgetCancellation(jobId)

	for start := 0; start < len(agents); start += size {

		// Cancellation is checked between waves, which is exactly where it is
		// useful and the only place it is honest: a wave already dispatched is
		// running on those hosts and konfig cannot recall it. Rolling out in
		// batches is precisely what an operator does when they expect to be able
		// to stop, and waves 2 through 10 of a wrong command used to land
		// regardless.
		if cp.jobCancelled(jobId) {
			slog.Info("batch job cancelled between waves",
				slog.String("job_id", jobId), slog.Int("dispatched", start), slog.Int("targets", len(agents)))
			return
		}

		end := start + size
		if end > len(agents) {
			end = len(agents)
		}

		taskIds := []string{}
		for _, agent := range agents[start:end] {
			id, err := dispatch(agent)
			if err != nil {
				slog.Error("batch job dispatch to agent failed", slog.String("job_id", jobId), slog.String("agent_id", agent.Id), slog.Any("error", err))
				continue
			}
			taskIds = append(taskIds, id)
		}

		cp.waitForTasks(taskIds, batchWaveTimeout)
	}
}

// Cancelling a batched run.
//
// In-memory rather than a column: a cancellation is only meaningful to the
// process currently walking that job's waves, and one that restarts mid-run has
// already stopped dispatching. Persisting it would suggest a guarantee that does
// not exist.
func (cp *Controlplane) cancelJob(jobId string) {
	cp.cancelMu.Lock()
	defer cp.cancelMu.Unlock()
	if cp.cancelled == nil {
		cp.cancelled = map[string]bool{}
	}
	cp.cancelled[jobId] = true
}

func (cp *Controlplane) jobCancelled(jobId string) bool {
	cp.cancelMu.RLock()
	defer cp.cancelMu.RUnlock()
	return cp.cancelled[jobId]
}

func (cp *Controlplane) forgetCancellation(jobId string) {
	cp.cancelMu.Lock()
	defer cp.cancelMu.Unlock()
	delete(cp.cancelled, jobId)
}

// rerunJob re-dispatches a job to the agents that failed it, and only those.
//
// The question after a fleet run is "what failed, and can I retry just that" -
// re-running the whole fan-out to fix three hosts of four hundred is how an
// operator turns one bad converge into four hundred more. The rerun is a new
// job, not a mutation of the old one: the failed run stays in history as it
// happened, which is the point of having history.
func (cp *Controlplane) rerunJob(w http.ResponseWriter, r *http.Request) {

	jobId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, jobId) {
		return
	}

	job, err := cp.storage.GetJob(jobId)
	if err != nil {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}
	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	tasks, err := cp.storage.ListTasksByJob(jobId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	failed := []string{}
	for _, task := range tasks {
		if task.Status == types.TaskStatusFailed {
			failed = append(failed, task.AgentId)
		}
	}
	if len(failed) == 0 {
		http.Error(w, "nothing to rerun: no agent failed this job", http.StatusBadRequest)
		return
	}

	// Targeted by id rather than by the original selector: the fleet may have
	// changed since, and a rerun that picked up hosts the first run never
	// touched would not be a rerun.
	rerun, online, dispatch, batchSize, err := cp.prepareJob(
		job.OrganisationId, types.Selector{}, failed, job.Function, job.Args, "",
		"rerun of "+jobId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	cp.auditor().Request(r, audit.ActionFor(job.Function), "rerun "+jobId, types.AuditSuccess,
		map[string]interface{}{"job_id": rerun.Id, "agents": len(failed)})

	if batchSize == 0 {
		for _, agent := range online {
			if _, err := dispatch(agent); err != nil {
				slog.Error("rerun dispatch failed", slog.String("job_id", rerun.Id), slog.String("agent_id", agent.Id), slog.Any("error", err))
			}
		}
	} else {
		go cp.runBatched(rerun.Id, online, batchSize, dispatch)
	}

	handlers.JSON(w, http.StatusAccepted, map[string]interface{}{
		"job":    rerun,
		"agents": failed,
	})
}

// cancelJobHandler stops a batched job before its next wave. It answers what it
// could and could not stop, rather than "cancelled": the waves already
// dispatched are running on those hosts, and saying otherwise would be a lie an
// operator acts on.
func (cp *Controlplane) cancelJobHandler(w http.ResponseWriter, r *http.Request) {

	jobId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, jobId) {
		return
	}

	job, err := cp.storage.GetJob(jobId)
	if err != nil {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}
	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	cp.cancelJob(jobId)

	report, err := cp.buildJobReport(job)
	dispatched := 0
	if err == nil {
		dispatched = len(report.Agents)
	}

	cp.auditor().Request(r, types.AuditRunFunction, jobId, types.AuditSuccess,
		map[string]interface{}{"cancelled": true, "already_dispatched": dispatched})

	handlers.JSON(w, http.StatusOK, map[string]interface{}{
		"job_id": jobId,
		"status": "cancelling",
		// Named plainly: konfig cannot recall work already on a host.
		"already_dispatched": dispatched,
		"note":               "waves not yet dispatched are cancelled; agents already sent this job will still run it",
	})
}

// waitForTasks blocks until every named task has returned (reached a terminal
// state) or the timeout elapses. The task-timeout sweep is the ultimate backstop
// against a task that never returns, so a wave always eventually proceeds.
func (cp *Controlplane) waitForTasks(taskIds []string, timeout time.Duration) {

	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(batchPollInterval)
	defer ticker.Stop()

	for range ticker.C {
		if time.Now().After(deadline) {
			return
		}

		pending := false
		for _, id := range taskIds {
			task, err := cp.storage.GetTask(id)
			if err != nil {
				continue
			}
			if task.Status == types.TaskStatusRunning || task.Status == types.TaskStatusPending {
				pending = true
				break
			}
		}
		if !pending {
			return
		}
	}
}

// jobAgentResult is one agent's return within a job.
type jobAgentResult struct {
	AgentId string           `json:"agent_id"`
	TaskId  string           `json:"task_id"`
	Status  types.TaskStatus `json:"status"`
	Result  string           `json:"result,omitempty"`
	Error   string           `json:"error,omitempty"`
}

// jobReport is a job plus its per-agent results and completion summary.
type jobReport struct {
	*types.Job
	Agents   []jobAgentResult `json:"agents"`
	Returned int              `json:"returned"`
	Total    int              `json:"total"`
	Complete bool             `json:"complete"`
	// Failed is how many agents failed, so a list can answer "did this go wrong"
	// without carrying every agent's result to say so.
	Failed int `json:"failed"`
}

// buildJobReport assembles a job's per-agent results from its tasks. A task in a
// terminal state (completed/failed) counts as returned. Total is the job's target
// count: fixed when the job was created: so a batched job (whose later waves'
// tasks do not exist yet) reports complete only once every target has returned,
// not merely the tasks dispatched so far.
func (cp *Controlplane) buildJobReport(job *types.Job) (jobReport, error) {

	tasks, err := cp.storage.ListTasksByJob(job.Id)
	if err != nil {
		return jobReport{}, err
	}

	report := jobReport{Job: job, Agents: []jobAgentResult{}, Total: job.Targets}
	for _, task := range tasks {
		report.Agents = append(report.Agents, jobAgentResult{
			AgentId: task.AgentId,
			TaskId:  task.Id,
			Status:  task.Status,
			Result:  task.Result,
			Error:   task.Error,
		})
		if task.Status == types.TaskStatusCompleted || task.Status == types.TaskStatusFailed {
			report.Returned++
		}
	}
	report.Complete = report.Returned >= job.Targets

	return report, nil
}

func (cp *Controlplane) getJob(w http.ResponseWriter, r *http.Request) {

	job, err := cp.storage.GetJob(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	// 404 rather than 403, as with agents: a job id is a uuid, and confirming one
	// exists in another tenant is the only thing 403 would add.
	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	report, err := cp.buildJobReport(job)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, report)
}

// streamJob streams a job's per-agent results over Server-Sent Events: a
// `result` event for each agent as it returns, then a final `done` event with
// the full report once the job completes (or the stream times out). It polls
// storage rather than subscribing: good enough for live returns without a
// controlplane-internal pub/sub.
func (cp *Controlplane) streamJob(w http.ResponseWriter, r *http.Request) {

	job, err := cp.storage.GetJob(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	sent := map[string]bool{}

	// emit sends a result event for each newly-returned agent and, once the job
	// is complete, a final done event. It returns true when the stream should end.
	emit := func() bool {
		report, err := cp.buildJobReport(job)
		if err != nil {
			return true
		}

		for _, result := range report.Agents {
			if sent[result.AgentId] {
				continue
			}
			if result.Status != types.TaskStatusCompleted && result.Status != types.TaskStatusFailed {
				continue
			}
			sent[result.AgentId] = true
			data, _ := json.Marshal(result)
			fmt.Fprintf(w, "event: result\ndata: %s\n\n", data)
		}

		if report.Complete {
			data, _ := json.Marshal(report)
			fmt.Fprintf(w, "event: done\ndata: %s\n\n", data)
			return true
		}
		return false
	}

	done := emit()
	flusher.Flush()
	if done {
		return
	}

	ticker := time.NewTicker(jobStreamPollInterval)
	defer ticker.Stop()
	deadline := time.After(jobStreamMaxDuration)

	for {
		select {
		case <-r.Context().Done():
			return
		case <-deadline:
			return
		case <-ticker.C:
			done := emit()
			flusher.Flush()
			if done {
				return
			}
		}
	}
}

// streamEvents tails fleet events over Server-Sent Events. It subscribes to the
// caller's org events subject (the whole fleet when auth is off) and writes each
// event as it arrives, with a periodic keepalive comment so idle connections and
// proxies stay open.
// historyLimit reads the ?history=N replay count, clamped to the stream's cap;
// 0 (or absent/invalid) means live-only.
func historyLimit(r *http.Request) int {
	n, err := strconv.Atoi(r.URL.Query().Get("history"))
	if err != nil || n < 0 {
		return 0
	}
	if n > 10000 {
		n = 10000
	}
	return n
}

func (cp *Controlplane) streamEvents(w http.ResponseWriter, r *http.Request) {

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	pattern := "events.>"
	if cp.authDB != nil {
		organisationId := middlewares.GetOrganisationIdentifier(r.Context())
		pattern = fmt.Sprintf("events.%s.>", organisationId.String())
	}

	// Subscribe before writing any response, so a subscription failure returns a
	// clean error status rather than a half-open event stream.
	// A buffered channel bridges the NATS callback goroutine to this request
	// goroutine, which is the only one that writes the response.
	// note: a slow client drops events past the buffer; a tail need not be
	// lossless. Switch to a per-client JetStream consumer if replay is needed.
	events := make(chan *types.Event, 64)
	unsubscribe, err := cp.messageBus.SubscribeEvents(pattern, func(event *types.Event) {
		select {
		case events <- event:
		default:
		}
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer unsubscribe()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	fmt.Fprint(w, ": ok\n\n")
	flusher.Flush()

	// Optional replay: ?history=N sends the last N stored events (oldest first)
	// before the live tail, so the events page opens with context. Live-only
	// clients (the CLI) omit it. History needs JetStream; without it this is a
	// no-op. A tiny window between history and the live subscription may drop or
	// repeat an event, which a tail tolerates.
	if history := historyLimit(r); history > 0 {
		if past, err := cp.messageBus.ReplayEvents(pattern, history); err != nil {
			slog.Error("events replay failed", slog.Any("error", err))
		} else {
			for _, event := range past {
				data, _ := json.Marshal(event)
				fmt.Fprintf(w, "data: %s\n\n", data)
			}
			flusher.Flush()
		}
	}

	keepalive := time.NewTicker(30 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case event := <-events:
			// No named SSE event: the category/name live in the payload, so the
			// default "message" event reaches both a browser EventSource and the
			// CLI (which reads data: lines).
			data, _ := json.Marshal(event)
			fmt.Fprintf(w, "data: %s\n\n", data)
			flusher.Flush()
		case <-keepalive.C:
			fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}

func (cp *Controlplane) listJobs(w http.ResponseWriter, r *http.Request) {

	paging := handlers.ParsePagination(r, storage.MaxJobs, storage.MaxJobs)

	// Scoped and filtered in the query. Filtering a page after reading it returns
	// short pages and a total that describes something the caller cannot see.
	organisationId, _ := cp.scoped(r)
	jobs, total, err := cp.storage.ListJobs(storage.ListJobsParams{
		OrganisationId: organisationId,
		Trigger:        r.URL.Query().Get("trigger"),
		FailedOnly:     r.URL.Query().Get("status") == "failed",
		Limit:          paging.Limit,
		Offset:         paging.Offset(),
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// One aggregate for the whole page. The list used to build a report per job,
	// each with its own task query: a fleet on a five-minute schedule makes 288
	// jobs a day, so a month of history was 8,601 round trips for one page.
	ids := make([]string, 0, len(jobs))
	for _, job := range jobs {
		ids = append(ids, job.Id)
	}
	summaries, err := cp.storage.JobSummaries(ids)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	reports := make([]jobReport, 0, len(jobs))
	for _, job := range jobs {
		summary := summaries[job.Id]
		reports = append(reports, jobReport{
			Job: job,
			// The per-agent rows are the detail endpoint's job: a list that
			// carried every agent's result would be the N+1 in another shape.
			Agents:   nil,
			Returned: summary.Returned,
			Total:    job.Targets,
			Complete: summary.Returned >= job.Targets,
			Failed:   summary.Failed,
		})
	}

	handlers.JSON(w, http.StatusOK, handlers.Paged(reports, total, paging))
}

// newLogger builds the JSON slog logger, taking the level from LOG_LEVEL
// (debug|info|warn|error, default info).
func newLogger(level string) *slog.Logger {
	var parsedLevel slog.Level
	if err := parsedLevel.UnmarshalText([]byte(level)); err != nil {
		parsedLevel = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsedLevel}))
}

// Run is the controlplane binary's entry point, returning the process exit code.
//
// It returns rather than calling os.Exit so the deferred Close calls below
// actually run: os.Exit skips deferred calls, so the old shape leaked the
// postgres pool and the NATS connection on every error path after they opened.
func Run() int {

	slog.SetDefault(newLogger(os.Getenv("LOG_LEVEL")))

	natsURL := os.Getenv("NATS_URL")
	if natsURL == "" {
		natsURL = defaultNatsURL
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = defaultPort
	}

	var store storage.Storage
	var postgresStore *storage.Postgres
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL != "" {
		connectedStore, err := storage.NewPostgres(databaseURL)
		if err != nil {
			slog.Error("failed to connect to postgres", slog.Any("error", err))
			return 1
		}
		defer connectedStore.Close()

		postgresStore = connectedStore
		store = connectedStore
		slog.Info("using postgres storage")
	} else {
		store = storage.NewMemory()
		slog.Info("using in-memory storage")
	}

	messageBus, err := messagebus.NewNamedMessageBus(natsURL, "konfig-controlplane")
	if err != nil {
		slog.Error("failed to connect to NATS", slog.Any("error", err))
		return 1
	}
	defer messageBus.Close()

	controlplane := NewControlplane(store, messageBus)
	controlplane.SetAgentToken(os.Getenv("AGENT_TOKEN"))
	controlplane.convergeOnSync = os.Getenv("CONVERGE_ON_SYNC") != "false"
	if days, err := strconv.Atoi(os.Getenv("RETENTION_DAYS")); err == nil {
		controlplane.retentionDays = days
	}
	// DRIFT_INTERVAL (seconds) tunes the drift-check cadence; 0 disables it.
	if secs, err := strconv.Atoi(os.Getenv("DRIFT_INTERVAL")); err == nil {
		controlplane.driftInterval = time.Duration(secs) * time.Second
	}
	controlplane.sshConfig = sshexec.Config{
		PrivateKeyPath: os.Getenv("KONFIG_SSH_KEY"),
		KnownHostsPath: os.Getenv("KONFIG_SSH_KNOWN_HOSTS"),
	}
	controlplane.applierBinaryPath = os.Getenv("KONFIG_APPLIER_BINARY")
	masterKey, err := secrets.ParseMasterKey(os.Getenv("KONFIG_MASTER_KEY"))
	if err != nil {
		slog.Error("invalid KONFIG_MASTER_KEY", slog.Any("error", err))
		return 1
	}
	controlplane.masterKey = masterKey
	if masterKey == nil {
		slog.Info("secrets disabled (set KONFIG_MASTER_KEY to enable sealed values)")
	}

	// Authentication is only available with postgres storage; in-memory mode
	// keeps the fully-open behaviour used for development.
	if postgresStore != nil {
		config := loadAuthConfig()
		if err := checkAuthConfig(config); err != nil {
			slog.Error("refusing to start with this authentication configuration", slog.Any("error", err))
			return 1
		}
		controlplane.EnableAuthentication(postgresStore.DB(), config)
	} else {
		slog.Info("authentication disabled (in-memory storage)")
	}

	err = controlplane.Start(port)
	slog.Error("controlplane stopped", slog.Any("error", err))
	return 1
}

// recommendedSigningKeyBytes is the length below which a session signing key is
// worth warning about: HS256 keys shorter than the hash output are the weak point
// of an otherwise fine scheme.
const recommendedSigningKeyBytes = 32

// checkAuthConfig refuses a configuration that would switch authentication on
// while leaving it forgeable. An empty JWT_SIGNING_TOKEN is the dangerous case:
// the HMAC still verifies, so anyone can mint a session for any organisation by
// signing a token with the empty key. Failing at startup makes that a deployment
// error the operator sees immediately instead of a silent open door.
//
// A short-but-present key only warns: it is weak rather than free to forge, and
// failing on it would lock an operator out of a running deployment on upgrade.
func checkAuthConfig(config variables.ServerServiceConfiguration) error {

	if strings.TrimSpace(config.JwtSigningToken) == "" {
		return fmt.Errorf("JWT_SIGNING_TOKEN is empty: with postgres storage authentication is on, " +
			"and an empty signing key accepts any session token an attacker signs with it")
	}

	if len(config.JwtSigningToken) < recommendedSigningKeyBytes {
		slog.Warn("JWT_SIGNING_TOKEN is shorter than recommended",
			slog.Int("bytes", len(config.JwtSigningToken)),
			slog.Int("recommended", recommendedSigningKeyBytes))
	}

	return nil
}

// loadAuthConfig reads the authentication configuration from the environment.
func loadAuthConfig() variables.ServerServiceConfiguration {

	tokenExpiry := 72
	if raw := os.Getenv("JWT_TOKEN_EXPIRY"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err == nil {
			tokenExpiry = parsed
		}
	}

	callbackURL := os.Getenv("GITHUB_CALLBACK_URL")
	if callbackURL == "" {
		callbackURL = "http://localhost:10720/authentication/github/callback"
	}

	frontendURL := os.Getenv("FRONTEND_URL")
	if frontendURL == "" {
		frontendURL = "http://localhost:5173"
	}

	gitSourceBranch := os.Getenv("GIT_SOURCE_BRANCH")
	if gitSourceBranch == "" {
		gitSourceBranch = "main"
	}

	gitSourceInstallationId := int64(0)
	if raw := os.Getenv("GIT_SOURCE_INSTALLATION_ID"); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil {
			gitSourceInstallationId = parsed
		}
	}

	return variables.ServerServiceConfiguration{
		JwtSigningToken:         os.Getenv("JWT_SIGNING_TOKEN"),
		JwtTokenExpiry:          tokenExpiry,
		GithubClientId:          os.Getenv("GITHUB_CLIENT_ID"),
		GithubClientSecret:      os.Getenv("GITHUB_CLIENT_SECRET"),
		GithubCallbackURL:       callbackURL,
		FrontendURL:             frontendURL,
		GithubAppId:             os.Getenv("GITHUB_APP_ID"),
		GithubAppPrivateKey:     os.Getenv("GITHUB_APP_PRIVATE_KEY"),
		GitSourceURL:            os.Getenv("GIT_SOURCE_URL"),
		GitSourceBranch:         gitSourceBranch,
		GitSourceInstallationId: gitSourceInstallationId,
		AgentEnrolmentToken:     os.Getenv("AGENT_ENROLMENT_TOKEN"),
		BasicAuthUser:           os.Getenv("BASIC_AUTH_USER"),
		BasicAuthPassword:       os.Getenv("BASIC_AUTH_PASSWORD"),
	}
}
