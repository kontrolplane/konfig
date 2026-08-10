package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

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

	// ponytail: fixed drift interval; make it configurable when someone needs to.
	driftCheckInterval = 5 * time.Minute

	taskTimeoutCheckInterval = 30 * time.Second
	taskTimeout              = 5 * time.Minute

	// ponytail: fixed batch pacing; make per-request if a fleet needs tuning.
	batchPollInterval = 500 * time.Millisecond
	batchWaveTimeout  = 2 * time.Minute

	// jobStreamPollInterval is how often the SSE stream re-reads a job's tasks.
	// It bounds the first-result latency `konfig run` can show (quick pillar),
	// so it is short; the read is one indexed query per open stream per tick.
	// ponytail: polling, not pub/sub; revisit if streams-per-controlplane grows.
	jobStreamPollInterval = 100 * time.Millisecond
	jobStreamMaxDuration  = taskTimeout + time.Minute
)

type Controlplane struct {
	storage    storage.Storage
	messageBus *messagebus.MessageBus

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

	// syncLocks serialises git syncs per organisation, so a webhook-triggered
	// sync cannot interleave with the poll loop's (two concurrent reconciles
	// could otherwise double-create objects).
	syncLocks sync.Map

	// convergeOnSync, when true, converges an org's online agents after a git
	// sync that changed anything, so a merged change rolls out immediately.
	// CONVERGE_ON_SYNC=false disables it; the drift check then applies changes.
	convergeOnSync bool

	// retentionDays, when > 0 (RETENTION_DAYS), prunes task/job/orchestration-run
	// history older than that many days on an hourly sweep. 0 keeps everything.
	retentionDays int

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
	return &Controlplane{
		storage:        store,
		messageBus:     messageBus,
		lastDispatched: map[string]types.DesiredState{},
	}
}

// SetAgentToken sets the shared secret agents must present to be admitted. An
// empty token disables the check (development default).
func (cp *Controlplane) SetAgentToken(token string) {
	cp.agentToken = token
}

// authorizeAgent decides whether a register/heartbeat payload may enrol, and
// resolves the organisation its token belongs to. An organisation enrolment
// token admits the agent into that organisation; the global AGENT_TOKEN admits
// it as unassigned (no organisation); an empty global token with no database
// disables the check entirely (development default).
func (cp *Controlplane) authorizeAgent(payload map[string]interface{}) (uuid.UUID, bool) {

	token, _ := payload["token"].(string)

	if cp.authDB != nil {
		organisationID, err := queries.OrganisationByAgentToken(cp.authDB, token)
		if err != nil {
			log.Printf("resolving agent token failed: %v", err)
		}
		if organisationID != uuid.Nil {
			return organisationID, true
		}
	}

	if cp.agentToken == "" {
		return uuid.Nil, true
	}

	return uuid.Nil, token == cp.agentToken
}

// EnableAuthentication turns on GitHub-auth and the org/teams/users/invitations
// API, backed by the given database and configuration.
func (cp *Controlplane) EnableAuthentication(db *sql.DB, cfg variables.ServerServiceConfiguration) {
	cp.authDB = db
	cp.authConfig = cfg

	// Seed the partial-converge baseline from the last dispatch persisted before
	// the restart, so the next config-change converge sends only what changed
	// rather than a full state to the whole fleet.
	if states, err := queries.LoadDispatchedStates(db); err != nil {
		log.Printf("loading dispatched state baseline: %v", err)
	} else if len(states) > 0 {
		cp.dispatchMu.Lock()
		cp.lastDispatched = states
		cp.dispatchMu.Unlock()
		log.Printf("restored partial-converge baseline for %d agents", len(states))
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

	go cp.watchAgentLiveness()
	go cp.watchDrift()
	go cp.watchTaskTimeouts()
	if cp.authDB != nil {
		go cp.watchGitSources()
		go cp.watchSchedules()
		if cp.retentionDays > 0 {
			go cp.watchRetention()
		}
		if err := cp.startReactorEngine(); err != nil {
			return err
		}
	}

	router := cp.buildRouter()

	log.Printf("Controlplane starting on :%s", port)
	return http.ListenAndServe(":"+port, corsMiddleware(router))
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
	router.HandleFunc("/git-source/webhook/{secret}", cp.gitSourceWebhook).Methods("POST")

	// Protected routes: everything below requires a valid session.
	protected := router.NewRoute().Subrouter()
	protected.Use(middlewares.AuthenticationMiddleware(cfg))

	cp.registerAgentRoutes(protected)

	protected.HandleFunc("/user", handlers.GetUser(db)).Methods("GET")
	protected.HandleFunc("/user", handlers.UpdateUser(cfg, db)).Methods("PATCH")

	protected.HandleFunc("/organisation/members", handlers.GetMembers(db)).Methods("GET")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.UpdateMemberRole(db)).Methods("PATCH")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.RemoveMember(db)).Methods("DELETE")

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
	protected.HandleFunc("/git-source/sync", cp.syncGitSourceNow).Methods("POST")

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
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")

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
					cp.emitEvent("agent", "offline", agent.ID, agent.OrganisationID, nil)
				}
			}
		}

		err := cp.storage.MarkStaleAgentsOffline(cutoff)
		if err != nil {
			log.Printf("Failed to mark stale agents offline: %v", err)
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
			log.Printf("Task timeout sweep failed: %v", err)
			continue
		}
		if failed > 0 {
			log.Printf("Failed %d timed-out task(s)", failed)
		}
	}
}

// orgToken renders an org id as an event subject token, empty for the nil org.
func orgToken(orgID uuid.UUID) string {
	if orgID == uuid.Nil {
		return ""
	}
	return orgID.String()
}

// emitEvent publishes a fleet event on the org's events subject. A failure to
// publish is logged, not fatal: events are a notification stream, not a
// system-of-record.
func (cp *Controlplane) emitEvent(category, name, agentID string, orgID uuid.UUID, data map[string]interface{}) {
	// Events are best-effort: with no message bus (unit tests) there is nothing
	// to publish to, and a fleet event is never worth a panic.
	if cp.messageBus == nil {
		return
	}
	event := &types.Event{
		ID:        uuid.New().String(),
		OrgID:     orgToken(orgID),
		Category:  category,
		Name:      name,
		AgentID:   agentID,
		Data:      data,
		Timestamp: time.Now(),
	}
	if err := cp.messageBus.PublishEvent(event); err != nil {
		log.Printf("Failed to publish %s.%s event: %v", category, name, err)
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
		log.Printf("Dropping event from agent %s: malformed payload", message.AgentID)
		return
	}

	organisationID, authorized := cp.authorizeAgent(payload)
	if !authorized {
		log.Printf("Rejecting event from agent %s: invalid token", message.AgentID)
		return
	}

	name, _ := payload["event"].(string)
	if name == "" {
		log.Printf("Dropping event from agent %s: missing event name", message.AgentID)
		return
	}

	data := map[string]interface{}{}
	if raw, ok := payload["data"].(map[string]interface{}); ok {
		data = raw
	}
	if beacon, ok := payload["beacon"].(string); ok && beacon != "" {
		data["beacon"] = beacon
	}

	cp.emitEvent("beacon", name, message.AgentID, organisationID, data)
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

	if cp.authDB == nil || event.OrgID == "" {
		return
	}

	organisationID, err := uuid.Parse(event.OrgID)
	if err != nil {
		return
	}

	reactors, err := queries.MatchReactors(cp.authDB, organisationID, event.Category, event.Name)
	if err != nil {
		log.Printf("Reactor match failed: %v", err)
		return
	}

	for _, reactor := range reactors {
		go cp.fireReactor(reactor, event)
	}
}

// fireReactor runs a matched reactor's action against the agent the event names.
func (cp *Controlplane) fireReactor(reactor types.Reactor, event *types.Event) {

	switch reactor.Action {
	case types.ReactorActionConverge:
		if event.AgentID == "" || !cp.allowReactorFire(reactor.Id.String(), event.AgentID) {
			return
		}
		log.Printf("Reactor %q converging %s on %s.%s", reactor.Name, event.AgentID, event.Category, event.Name)
		// A reactor fires to fix something now, so it must do the full check pass.
		cp.converge(event.AgentID, dispatchFull)

	case types.ReactorActionRun:
		if event.AgentID == "" || !cp.allowReactorFire(reactor.Id.String(), event.AgentID) {
			return
		}
		taskType, payload, err := resolveFunction(reactor.Function, reactor.Args)
		if err != nil {
			log.Printf("Reactor %q: %v", reactor.Name, err)
			return
		}
		log.Printf("Reactor %q running %q on %s", reactor.Name, reactor.Function, event.AgentID)
		if _, err := cp.dispatchTask(event.AgentID, "", taskType, payload); err != nil {
			log.Printf("Reactor %q dispatch failed: %v", reactor.Name, err)
		}

	case types.ReactorActionWebhook:
		cp.postReactorWebhook(reactor, event)
	}
}

// allowReactorFire reports whether a converge/run reactor may fire for an agent
// now, enforcing the per-reactor+agent cooldown.
func (cp *Controlplane) allowReactorFire(reactorID, agentID string) bool {

	cp.reactorMu.Lock()
	defer cp.reactorMu.Unlock()

	if cp.reactorFired == nil {
		cp.reactorFired = map[string]time.Time{}
	}

	key := reactorID + ":" + agentID
	now := time.Now()
	if last, ok := cp.reactorFired[key]; ok && now.Sub(last) < reactorCooldown {
		return false
	}
	cp.reactorFired[key] = now
	return true
}

// postReactorWebhook POSTs the event as JSON to the reactor's webhook URL.
func (cp *Controlplane) postReactorWebhook(reactor types.Reactor, event *types.Event) {

	data, err := json.Marshal(event)
	if err != nil {
		return
	}

	client := &http.Client{Timeout: 10 * time.Second}
	response, err := client.Post(reactor.WebhookURL, "application/json", bytes.NewReader(data))
	if err != nil {
		log.Printf("Reactor %q webhook to %s failed: %v", reactor.Name, reactor.WebhookURL, err)
		return
	}
	response.Body.Close()
}

func (cp *Controlplane) handleAgentRegistration(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		log.Printf("Dropping register message from agent %s: malformed payload", message.AgentID)
		return
	}

	organisationID, authorized := cp.authorizeAgent(payload)
	if !authorized {
		log.Printf("Rejecting registration from agent %s: invalid token", message.AgentID)
		return
	}

	name, ok := payload["name"].(string)
	if !ok {
		log.Printf("Dropping register message from agent %s: missing name", message.AgentID)
		return
	}

	agent := &types.Agent{
		ID:             message.AgentID,
		Name:           name,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          factsFromPayload(payload),
		OrganisationID: organisationID,
	}

	cp.storage.CreateAgent(agent)
	log.Printf("Agent %s registered", agent.ID)

	cp.emitEvent("agent", "registered", agent.ID, organisationID, map[string]interface{}{"name": name, "facts": agent.Facts})

	// A registration means the agent (re)connected: re-issue its desired state.
	// Fast: a reconnect with unchanged state is a no-op the agent can skip; the
	// drift check catches anything that changed while it was gone.
	cp.converge(agent.ID, dispatchFast)
}

func (cp *Controlplane) handleHeartbeat(message *types.Message) {

	payload, ok := message.Payload.(map[string]interface{})
	if !ok {
		log.Printf("Dropping heartbeat from agent %s: malformed payload", message.AgentID)
		return
	}

	organisationID, authorized := cp.authorizeAgent(payload)
	if !authorized {
		log.Printf("Rejecting heartbeat from agent %s: invalid token", message.AgentID)
		return
	}

	name, _ := payload["name"].(string)
	facts := factsFromPayload(payload)

	agent := &types.Agent{
		ID:             message.AgentID,
		Name:           name,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          facts,
		OrganisationID: organisationID,
	}

	// A heartbeat refreshes the agent record. Reconverge only when it is new or
	// its facts/organisation changed, so re-labelling an agent re-targets it
	// promptly without dispatching on every 10-second beat.
	existing, err := cp.storage.GetAgent(message.AgentID)
	changed := err != nil || !factsEqual(existing.Facts, facts) || existing.OrganisationID != organisationID
	cameOnline := err != nil || existing.Status != types.AgentStatusOnline

	cp.storage.CreateAgent(agent)

	if cameOnline {
		cp.emitEvent("agent", "online", agent.ID, organisationID, nil)
	}

	if changed {
		// Fast: this fires on a facts/org change (state differs → the agent
		// full-passes anyway) or on the controlplane rediscovering a still-running
		// agent after its own restart (state identical → the agent skips, avoiding
		// a fleet-wide check storm).
		cp.converge(agent.ID, dispatchFast)
	}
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
func (cp *Controlplane) converge(agentID string, mode dispatchMode) {

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		log.Printf("Failed to load agent %s for converge: %v", agentID, err)
		return
	}

	state := cp.computeDesiredState(agent)

	cp.dispatchDesiredState(agentID, state, mode)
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

	if cp.authDB != nil && agent.OrganisationID != uuid.Nil {
		ordered = append(ordered, cp.matchedProfileStates(agent, reveal)...)
	}

	manual, err := cp.storage.GetDesiredState(agent.ID)
	if err != nil {
		log.Printf("Failed to load manual desired state for agent %s: %v", agent.ID, err)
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
		for _, id := range source.state.ResourceIDs() {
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

	profiles, err := queries.ListProfiles(cp.authDB, agent.OrganisationID)
	if err != nil {
		log.Printf("Failed to load profiles for agent %s: %v", agent.ID, err)
		return nil
	}

	vars := cp.templateVars(agent, reveal)

	sources := []stateSource{}
	for _, profile := range profiles {
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		// Included modules are expanded first; the profile's own document is
		// applied last so it can override what a module produced.
		for _, include := range profile.Includes {
			state, moduleID, err := cp.renderInclude(agent, include, vars)
			if err != nil {
				log.Printf("Profile %s include %q failed for agent %s: %v", profile.Id, include.Module, agent.ID, err)
				continue
			}
			sources = append(sources, stateSource{
				source: types.ResourceSource{
					Origin:      "module",
					ProfileID:   profile.Id.String(),
					ProfileName: profile.Name,
					ModuleID:    moduleID,
					ModuleName:  include.Module,
				},
				state: state,
			})
		}

		state, err := config.Parse([]byte(profile.Document), vars)
		if err != nil {
			log.Printf("Profile %s failed to render for agent %s: %v", profile.Id, agent.ID, err)
			continue
		}
		sources = append(sources, stateSource{
			source: types.ResourceSource{
				Origin:      "profile",
				ProfileID:   profile.Id.String(),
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
func (cp *Controlplane) renderInclude(agent *types.Agent, include types.Include, baseVars map[string]any) (types.DesiredState, string, error) {

	module, err := queries.GetModuleByName(cp.authDB, agent.OrganisationID, include.Module)
	if err != nil {
		return types.DesiredState{}, "", err
	}

	params := map[string]string{}
	for _, parameter := range module.Parameters {
		params[parameter.Name] = parameter.Default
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
		"agent_id": agent.ID,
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

	if cp.authDB == nil || agent.OrganisationID == uuid.Nil {
		return merged
	}

	values, err := queries.ListValues(cp.authDB, agent.OrganisationID)
	if err != nil {
		log.Printf("Failed to load values for agent %s: %v", agent.ID, err)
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
		public, private, err = queries.OrgPrivateKey(cp.authDB, agent.OrganisationID, cp.masterKey)
		if err != nil {
			log.Printf("cannot load org key to open sealed values for agent %s: %v", agent.ID, err)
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
			value, ok := os.LookupEnv(name)
			if !ok {
				err = fmt.Errorf("environment variable %q is not set", name)
			}
			plaintext = value
		case strings.HasPrefix(item, "file://"):
			var raw []byte
			raw, err = os.ReadFile(strings.TrimPrefix(item, "file://"))
			plaintext = strings.TrimRight(string(raw), "\n")
		default:
			continue
		}
		if err != nil {
			log.Printf("resolving secret value %q for agent %s: %v", key, agent.ID, err)
			continue
		}
		merged[key] = plaintext
		plaintexts = append(plaintexts, plaintext)
	}

	cp.rememberSecrets(agent.ID, plaintexts)
}

// rememberSecrets records the plaintext secrets last revealed to an agent so a
// later task report from that agent can be scrubbed of them. Each reveal
// replaces the set, so a removed secret stops being tracked.
func (cp *Controlplane) rememberSecrets(agentID string, plaintexts []string) {
	cp.secretsMu.Lock()
	defer cp.secretsMu.Unlock()
	if cp.dispatchedSecrets == nil {
		cp.dispatchedSecrets = map[string][]string{}
	}
	if len(plaintexts) == 0 {
		delete(cp.dispatchedSecrets, agentID)
		return
	}
	cp.dispatchedSecrets[agentID] = plaintexts
}

// scrubSecrets replaces any known plaintext secret for an agent with a redaction
// marker before its task output is stored, so a secret an agent echoes back
// (a failed command, a diff) never lands in the database or the events log.
// ponytail: substring replace over the tracked set; enough for the report path.
func (cp *Controlplane) scrubSecrets(agentID, text string) string {
	cp.secretsMu.Lock()
	plaintexts := cp.dispatchedSecrets[agentID]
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
func (cp *Controlplane) dispatchDesiredState(agentID string, state types.DesiredState, mode dispatchMode) []*types.Task {

	// Resolve konfig:// sources up front so the state we track as the baseline
	// carries source_hash: a changed artifact then reads as a changed resource
	// in the next partial diff. (dispatchStateRun resolves again; it is idempotent
	// and a no-op when there are no sources.)
	cp.resolveFileSources(agentID, &state)

	previous, hadPrevious := cp.getLastDispatched(agentID)
	cp.setLastDispatched(agentID, state)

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

	task, err := cp.dispatchStateRun(agentID, "", toSend, false, mode == dispatchFast)
	if err != nil {
		log.Printf("Failed to dispatch state run to agent %s: %v", agentID, err)
		return []*types.Task{}
	}

	return []*types.Task{task}
}

func (cp *Controlplane) getLastDispatched(agentID string) (types.DesiredState, bool) {
	cp.dispatchMu.Lock()
	defer cp.dispatchMu.Unlock()
	state, ok := cp.lastDispatched[agentID]
	return state, ok
}

func (cp *Controlplane) setLastDispatched(agentID string, state types.DesiredState) {
	cp.dispatchMu.Lock()
	cp.lastDispatched[agentID] = state
	cp.dispatchMu.Unlock()

	// Persist so the diff survives a restart. Best effort: a write failure only
	// costs a full converge next time, so it must never block a dispatch.
	if cp.authDB != nil {
		if err := queries.SaveDispatchedState(cp.authDB, agentID, state); err != nil {
			log.Printf("persisting dispatched state for agent %s: %v", agentID, err)
		}
	}
}

func (cp *Controlplane) forgetLastDispatched(agentID string) {
	cp.dispatchMu.Lock()
	delete(cp.lastDispatched, agentID)
	cp.dispatchMu.Unlock()

	if cp.authDB != nil {
		if err := queries.DeleteDispatchedState(cp.authDB, agentID); err != nil {
			log.Printf("forgetting dispatched state for agent %s: %v", agentID, err)
		}
	}
}

// dispatchStateRun sends a state task carrying the whole desired state. When
// test is true the agent reports what would change without writing anything.
// When fast is true the agent may skip the check pass if the state is unchanged
// since its last clean converge. jobID, when non-empty, links the task to a job.
func (cp *Controlplane) dispatchStateRun(agentID, jobID string, state types.DesiredState, test, fast bool) (*types.Task, error) {

	cp.resolveFileSources(agentID, &state)

	payload := map[string]interface{}{
		"state": state,
		"test":  test,
		"fast":  fast,
	}

	return cp.dispatchTask(agentID, jobID, "state", payload)
}

// resolveFileSources inlines the content of any file resource that references
// the org file store (source = "konfig://<name>") before the state goes out
// over NATS. A file whose source cannot be resolved is dropped with a log
// rather than applied with empty content. Sources need auth mode (the store is
// org-scoped); without it, sourced files are dropped.
func (cp *Controlplane) resolveFileSources(agentID string, state *types.DesiredState) {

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

	organisationID := uuid.Nil
	if agent, err := cp.storage.GetAgent(agentID); err == nil {
		organisationID = agent.OrganisationID
	}

	resolved := make([]types.File, 0, len(state.Files))
	for _, file := range state.Files {
		if file.Source == "" {
			resolved = append(resolved, file)
			continue
		}

		name, ok := strings.CutPrefix(file.Source, "konfig://")
		if !ok {
			log.Printf("file %q has unsupported source %q, dropping", file.Name, file.Source)
			continue
		}

		if cp.authDB == nil || organisationID == uuid.Nil {
			log.Printf("file %q sources %q but the file store needs auth mode, dropping", file.Name, file.Source)
			continue
		}

		artifact, err := queries.GetFileByName(cp.authDB, organisationID, name)
		if err != nil {
			log.Printf("file %q source %q unresolved: %v, dropping", file.Name, file.Source, err)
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

// handleArtifactRequest resolves an agent's artifact fetch (over NATS
// request/reply): it authenticates the caller by its org agent token and returns
// the artifact's content scoped to that organisation.
func (cp *Controlplane) handleArtifactRequest(request *types.ArtifactRequest) *types.ArtifactReply {

	if cp.authDB == nil {
		return &types.ArtifactReply{Error: "file store unavailable"}
	}

	organisationID, err := queries.OrganisationByAgentToken(cp.authDB, request.Token)
	if err != nil || organisationID == uuid.Nil {
		return &types.ArtifactReply{Error: "unauthorized"}
	}

	artifact, err := queries.GetFileByHash(cp.authDB, organisationID, request.Hash)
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
			log.Printf("retention sweep failed: %v", err)
			continue
		}
		if pruned > 0 {
			log.Printf("retention: pruned %d records older than %d days", pruned, cp.retentionDays)
		}
	}
}

func (cp *Controlplane) watchDrift() {

	ticker := time.NewTicker(driftCheckInterval)
	defer ticker.Stop()

	for range ticker.C {
		agents, err := cp.storage.ListAgents()
		if err != nil {
			log.Printf("Drift check failed to list agents: %v", err)
			continue
		}

		for _, agent := range agents {
			if agent.Status == types.AgentStatusOnline {
				// The drift check's whole job is catching out-of-band drift, so it
				// always does the full check pass (never fast, never partial).
				cp.converge(agent.ID, dispatchFull)
			}
		}
	}
}

// handleTaskAck marks a dispatched task as running: the agent picked it up and
// started executing. A result that raced ahead of the ack wins: an ack never
// downgrades a terminal status.
func (cp *Controlplane) handleTaskAck(message *types.Message) {

	task, err := cp.storage.GetTask(message.TaskID)
	if err != nil {
		log.Printf("Dropping ack for unknown task %s", message.TaskID)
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
		log.Printf("Dropping task result for task %s: malformed payload", message.TaskID)
		return
	}

	task, err := cp.storage.GetTask(message.TaskID)
	if err != nil {
		log.Printf("Task not found: %s", message.TaskID)
		return
	}

	errorMessage, hasError := payload["error"].(string)
	if hasError {
		task.Status = types.TaskStatusFailed
		task.Error = cp.scrubSecrets(task.AgentID, errorMessage)
	} else {
		task.Status = types.TaskStatusCompleted
		if result, ok := payload["result"].(string); ok {
			task.Result = cp.scrubSecrets(task.AgentID, result)
		}
	}

	cp.storage.UpdateTask(task)

	orgID := uuid.Nil
	if agent, err := cp.storage.GetAgent(task.AgentID); err == nil {
		orgID = agent.OrganisationID
	}
	status := string(task.Status)
	if task.JobID != "" {
		cp.emitEvent("job", "returned", task.AgentID, orgID, map[string]interface{}{
			"job_id": task.JobID, "status": status, "result": task.Result, "error": task.Error,
		})
	}
	if task.TaskType == "state" {
		cp.emitEvent("state", "result", task.AgentID, orgID, map[string]interface{}{
			"status": status, "result": task.Result, "error": task.Error,
		})
	}
}

func (cp *Controlplane) listAgents(w http.ResponseWriter, r *http.Request) {

	agents, err := cp.storage.ListAgents()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(agents)
}

func (cp *Controlplane) createTask(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	var request struct {
		TaskType string                 `json:"task_type"`
		Payload  map[string]interface{} `json:"payload"`
	}

	err := json.NewDecoder(r.Body).Decode(&request)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	task, err := cp.dispatchTask(agentID, "", request.TaskType, request.Payload)
	if err != nil {
		http.Error(w, "failed to dispatch task", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(task)
}

func (cp *Controlplane) applyConfig(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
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

	err = cp.storage.SetDesiredState(agentID, state)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// A manual apply pushes new config: send only the changed requisite closure.
	tasks := cp.dispatchDesiredState(agentID, state, dispatchPartial)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(tasks)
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
	agentID := vars["id"]

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(agent)
}

func (cp *Controlplane) deleteAgent(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	orgID := uuid.Nil
	if agent, err := cp.storage.GetAgent(agentID); err == nil {
		orgID = agent.OrganisationID
	}

	err := cp.storage.DeleteAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	cp.forgetLastDispatched(agentID)
	cp.emitEvent("agent", "deregistered", agentID, orgID, nil)

	w.WriteHeader(http.StatusNoContent)
}

// getSealingKey returns the organisation's public sealing key (base64),
// generating the keypair on first request. `konfig seal` fetches it to encrypt
// a secret into an ENC[...] value committed to the config repo.
func (cp *Controlplane) getSealingKey(w http.ResponseWriter, r *http.Request) {

	organisationID := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationID == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	if cp.masterKey == nil {
		http.Error(w, "secrets are not enabled on this controlplane (set KONFIG_MASTER_KEY)", http.StatusNotImplemented)
		return
	}

	public, err := queries.EnsureOrgKeypair(cp.authDB, organisationID, cp.masterKey)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"public_key": base64.StdEncoding.EncodeToString(public),
	})
}

func (cp *Controlplane) getAgentState(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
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
	outcomes, convergedAt := cp.latestConvergeOutcomes(agentID, provenance)

	// Emit the merged state plus a resource-id → source map so the UI can show
	// where each resource comes from. `sources` is always an object, never null.
	response := struct {
		types.DesiredState
		Sources     map[string]types.ResourceSource `json:"sources"`
		Outcomes    map[string]string               `json:"outcomes"`
		ConvergedAt *time.Time                      `json:"converged_at,omitempty"`
	}{DesiredState: state, Sources: provenance, Outcomes: outcomes, ConvergedAt: convergedAt}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// latestConvergeOutcomes reads an agent's most recent state task and maps each
// resource id to the outcome of that converge: applied, unchanged, failed, or
// skipped. It returns an empty map (and nil time) when the agent has not
// converged yet. Only ids in known are kept, so the report's summary and beacon
// lines are ignored.
func (cp *Controlplane) latestConvergeOutcomes(agentID string, known map[string]types.ResourceSource) (map[string]string, *time.Time) {
	task := cp.latestRealStateTask(agentID)
	if task == nil {
		return map[string]string{}, nil
	}
	convergedAt := task.CreatedAt
	return parseConvergeOutcomes(stateTaskReport(task), known), &convergedAt
}

// stateTaskReport is the per-resource report a state task carries: in Result on
// success, in Error when the converge failed.
func stateTaskReport(task *types.Task) string {
	if task.Result != "" {
		return task.Result
	}
	return task.Error
}

// latestRealStateTask returns an agent's most recent converge that actually did
// work: not a dry-run (konfig test), and not a reconnect fast-path no-op (whose
// report carries no per-resource lines). Nil when the agent has not converged.
func (cp *Controlplane) latestRealStateTask(agentID string) *types.Task {
	tasks, err := cp.storage.ListTasksByAgent(agentID)
	if err != nil {
		return nil
	}
	for _, task := range tasks { // newest first
		if task.TaskType != "state" {
			continue
		}
		if test, _ := task.Payload["test"].(bool); test {
			continue
		}
		applied, notApplied := convergeCounts(stateTaskReport(task))
		if applied+notApplied == 0 {
			continue
		}
		return task
	}
	return nil
}

// convergeCounts counts resources in their desired state (applied or already
// managed) versus not (failed or skipped) from a converge report, ignoring the
// summary and note lines.
func convergeCounts(report string) (applied, notApplied int) {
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
		if strings.HasPrefix(rest, "failed") || strings.HasPrefix(rest, "skipped") {
			notApplied++
		} else {
			applied++
		}
	}
	return applied, notApplied
}

// agentsConvergeSummary returns each agent's applied/not-applied resource counts
// from its last real converge, so the fleet list and overview can show at a
// glance how much of each agent is in its desired state.
func (cp *Controlplane) agentsConvergeSummary(w http.ResponseWriter, r *http.Request) {

	agents, err := cp.storage.ListAgents()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	type summary struct {
		Applied     int        `json:"applied"`
		NotApplied  int        `json:"not_applied"`
		ConvergedAt *time.Time `json:"converged_at"`
	}
	out := map[string]summary{}
	for _, agent := range agents {
		task := cp.latestRealStateTask(agent.ID)
		if task == nil {
			continue
		}
		applied, notApplied := convergeCounts(stateTaskReport(task))
		convergedAt := task.CreatedAt
		out[agent.ID] = summary{Applied: applied, NotApplied: notApplied, ConvergedAt: &convergedAt}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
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
	agentID := vars["id"]

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	state := cp.computeDesiredState(agent)

	task, err := cp.dispatchStateRun(agentID, "", state, true, false)
	if err != nil {
		http.Error(w, "failed to dispatch test run", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(task)
}

// getAgentProfiles returns the profiles whose selector currently matches the
// agent, in priority order.
func (cp *Controlplane) getAgentProfiles(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	matched := []types.Profile{}

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	if cp.authDB != nil && agent.OrganisationID != uuid.Nil {
		profiles, err := queries.ListProfiles(cp.authDB, agent.OrganisationID)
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

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(matched)
}

// listTeamAgents returns the agents attached to a team, so the teams page can
// show (and link to) them, the reverse of assigning teams on the agent page.
func (cp *Controlplane) listTeamAgents(w http.ResponseWriter, r *http.Request) {

	organisationID := middlewares.GetOrganisationIdentifier(r.Context())

	teamID, err := uuid.Parse(mux.Vars(r)["team_id"])
	if err != nil {
		http.Error(w, "invalid team id", http.StatusBadRequest)
		return
	}

	ids, err := queries.ListTeamAgentIDs(cp.authDB, teamID, organisationID)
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

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(agents)
}

// convergeProfile reconverges every online agent in the caller's organisation
// that the profile currently matches, so a just-edited profile takes effect
// immediately rather than at the next drift tick.
func (cp *Controlplane) convergeProfile(w http.ResponseWriter, r *http.Request) {

	organisationID := middlewares.GetOrganisationIdentifier(r.Context())

	profileID, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid profile id", http.StatusBadRequest)
		return
	}

	profile, err := queries.GetProfile(cp.authDB, profileID, organisationID)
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
		if agent.OrganisationID != organisationID {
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
		cp.converge(agent.ID, dispatchPartial)
		converged++
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]int{"converged": converged})
}

// testProfile dispatches a dry-run to every online agent the profile matches,
// returning the created tasks keyed by agent so the caller can poll each report.
func (cp *Controlplane) testProfile(w http.ResponseWriter, r *http.Request) {

	organisationID := middlewares.GetOrganisationIdentifier(r.Context())

	profileID, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid profile id", http.StatusBadRequest)
		return
	}

	profile, err := queries.GetProfile(cp.authDB, profileID, organisationID)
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
		if agent.OrganisationID != organisationID || agent.Status != types.AgentStatusOnline {
			continue
		}
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		state := cp.computeDesiredState(agent)

		task, err := cp.dispatchStateRun(agent.ID, "", state, true, false)
		if err != nil {
			log.Printf("Failed to dispatch test run to agent %s: %v", agent.ID, err)
			continue
		}
		previews[agent.ID] = task.ID
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(previews)
}

// listLatestStateTasks returns the most recent converge (state) task per agent,
// letting the dashboard roll up fleet convergence health in one request.
func (cp *Controlplane) listLatestStateTasks(w http.ResponseWriter, r *http.Request) {

	tasks, err := cp.storage.LatestStateTasks()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(tasks)
}

func (cp *Controlplane) listAgentTasks(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentID := vars["id"]

	tasks, err := cp.storage.ListTasksByAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(tasks)
}

// dispatchTask stores a new task and publishes it to the agent; the task is
// marked failed immediately when publishing does not succeed. jobID, when
// non-empty, links the task to a fleet job.
func (cp *Controlplane) dispatchTask(agentID, jobID, taskType string, payload map[string]interface{}) (*types.Task, error) {

	// pending means dispatched; the agent's start ack flips it to running.
	task := &types.Task{
		ID:        uuid.New().String(),
		AgentID:   agentID,
		JobID:     jobID,
		TaskType:  taskType,
		Payload:   payload,
		Status:    types.TaskStatusPending,
		CreatedAt: time.Now(),
	}

	cp.storage.CreateTask(task)

	message := &types.Message{
		Type:      types.MessageTypeTask,
		AgentID:   agentID,
		TaskID:    task.ID,
		Payload:   task,
		Timestamp: time.Now(),
	}

	err := cp.messageBus.PublishToAgent(agentID, message)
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
	taskID := vars["id"]

	task, err := cp.storage.GetTask(taskID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(task)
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
func (cp *Controlplane) prepareJob(organisationID uuid.UUID, selector types.Selector, function string, args map[string]interface{}, batch string) (*types.Job, []*types.Agent, func(*types.Agent) (string, error), int, error) {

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
	online := []*types.Agent{}
	offlineAgents := []*types.Agent{}
	for _, agent := range agents {
		if cp.authDB != nil && agent.OrganisationID != organisationID {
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
	sshHosts := cp.matchingSSHHosts(organisationID, selector, function)

	job := &types.Job{
		ID:        uuid.New().String(),
		Function:  function,
		Args:      args,
		Targets:   len(online) + len(offlineAgents) + len(sshHosts),
		CreatedAt: time.Now(),
	}
	if err := cp.storage.CreateJob(job); err != nil {
		return nil, nil, nil, 0, err
	}

	for _, host := range sshHosts {
		if function == "converge" {
			go cp.convergeSSHHost(host, job.ID, organisationID)
		} else {
			go cp.runSSHHost(host, job.ID, organisationID, function, args)
		}
	}

	// Record an offline agent's failure up front so the job reports it without
	// waiting on an agent that will never answer.
	offlineTaskType := "state"
	if !converge {
		offlineTaskType = taskType
	}
	for _, agent := range offlineAgents {
		cp.recordOfflineTask(agent.ID, job.ID, offlineTaskType)
		cp.emitEvent("job", "returned", agent.ID, agent.OrganisationID, map[string]interface{}{
			"job_id": job.ID, "status": string(types.TaskStatusFailed), "error": "agent offline",
		})
	}

	dispatch := func(agent *types.Agent) (string, error) {
		if converge {
			task, err := cp.dispatchStateRun(agent.ID, job.ID, cp.computeDesiredState(agent), false, false)
			if err != nil {
				return "", err
			}
			return task.ID, nil
		}
		task, err := cp.dispatchTask(agent.ID, job.ID, taskType, payload)
		if err != nil {
			return "", err
		}
		return task.ID, nil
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
func (cp *Controlplane) matchingSSHHosts(organisationID uuid.UUID, selector types.Selector, function string) []types.SSHHost {

	if cp.authDB == nil || organisationID == uuid.Nil || !sshRunnable(function) || !cp.sshConfig.Enabled() {
		return nil
	}

	// Converge needs the applier binary to copy to the host; without it, ssh
	// hosts sit out a converge rather than failing it.
	if function == "converge" && cp.applierBinaryPath == "" {
		return nil
	}

	hosts, err := queries.ListSSHHosts(cp.authDB, organisationID)
	if err != nil {
		log.Printf("listing ssh hosts for run failed: %v", err)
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
func (cp *Controlplane) runSSHHost(host types.SSHHost, jobID string, organisationID uuid.UUID, function string, args map[string]interface{}) {

	command := "true" // ping: a no-op that succeeds when the connection does.
	taskType := "ping"
	if function == "command" {
		command, _ = args["command"].(string)
		taskType = "shell"
	}

	task := &types.Task{
		ID:        uuid.New().String(),
		AgentID:   "ssh:" + host.Name,
		JobID:     jobID,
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

	cp.emitEvent("job", "returned", task.AgentID, organisationID, map[string]interface{}{
		"job_id": jobID, "status": string(task.Status), "error": task.Error,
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
func (cp *Controlplane) convergeSSHHost(host types.SSHHost, jobID string, organisationID uuid.UUID) {

	task := &types.Task{
		ID:        uuid.New().String(),
		AgentID:   "ssh:" + host.Name,
		JobID:     jobID,
		TaskType:  "state",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	cp.storage.CreateTask(task)

	result, err := cp.runSSHConverge(host, organisationID)
	task.Result = cp.scrubSecrets(task.AgentID, strings.TrimRight(result, "\n"))
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = cp.scrubSecrets(task.AgentID, err.Error())
	} else {
		task.Status = types.TaskStatusCompleted
	}
	cp.storage.UpdateTask(task)

	cp.emitEvent("job", "returned", task.AgentID, organisationID, map[string]interface{}{
		"job_id": jobID, "status": string(task.Status), "error": task.Error,
	})
}

// runSSHConverge dials the host, gathers its facts to refine targeting, renders
// its desired state, and applies it with the pushed applier over a single
// connection.
func (cp *Controlplane) runSSHConverge(host types.SSHHost, organisationID uuid.UUID) (string, error) {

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
		log.Printf("ssh converge %s: gathering facts failed, using declared facts: %v", host.Name, err)
	}

	target := &types.Agent{ID: "ssh:" + host.Name, Name: host.Name, Facts: facts, OrganisationID: organisationID}
	state := cp.computeDesiredState(target)
	cp.inlineFileSources(organisationID, &state)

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
func (cp *Controlplane) inlineFileSources(organisationID uuid.UUID, state *types.DesiredState) {

	resolved := make([]types.File, 0, len(state.Files))
	for _, file := range state.Files {
		if file.Source == "" {
			resolved = append(resolved, file)
			continue
		}
		name, ok := strings.CutPrefix(file.Source, "konfig://")
		if !ok {
			log.Printf("file %q has unsupported source %q, dropping", file.Name, file.Source)
			continue
		}
		artifact, err := queries.GetFileByName(cp.authDB, organisationID, name)
		if err != nil {
			log.Printf("file %q source %q unresolved: %v, dropping", file.Name, file.Source, err)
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

	var request struct {
		Selector types.Selector         `json:"selector"`
		Function string                 `json:"function"`
		Args     map[string]interface{} `json:"args"`
		Batch    string                 `json:"batch"`
	}

	err := json.NewDecoder(r.Body).Decode(&request)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	organisationID := uuid.Nil
	if cp.authDB != nil {
		organisationID = middlewares.GetOrganisationIdentifier(r.Context())
	}

	job, online, dispatch, batchSize, err := cp.prepareJob(organisationID, request.Selector, request.Function, request.Args, request.Batch)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	dispatched := make([]string, 0, len(online))
	for _, agent := range online {
		dispatched = append(dispatched, agent.ID)
	}

	if batchSize == 0 {
		for _, agent := range online {
			if _, err := dispatch(agent); err != nil {
				log.Printf("Failed to dispatch job %s to agent %s: %v", job.ID, agent.ID, err)
			}
		}
	} else {
		// Rolling fan-out: dispatch a wave, wait for it to return, then the next.
		// Runs in the background so the request returns the job immediately.
		go cp.runBatched(job.ID, online, batchSize, dispatch)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"job":     job,
		"agents":  dispatched,
		"offline": job.Targets - len(online),
		"batch":   batchSize,
	})
}

// recordOfflineTask stores a failed task for an offline agent so a fleet job
// reports it as unreachable rather than silently omitting it. The task is not
// published: the agent is not listening.
func (cp *Controlplane) recordOfflineTask(agentID, jobID, taskType string) {

	task := &types.Task{
		ID:        uuid.New().String(),
		AgentID:   agentID,
		JobID:     jobID,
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
func (cp *Controlplane) runBatched(jobID string, agents []*types.Agent, size int, dispatch func(*types.Agent) (string, error)) {

	for start := 0; start < len(agents); start += size {
		end := start + size
		if end > len(agents) {
			end = len(agents)
		}

		taskIDs := []string{}
		for _, agent := range agents[start:end] {
			id, err := dispatch(agent)
			if err != nil {
				log.Printf("Batch job %s: dispatch to %s failed: %v", jobID, agent.ID, err)
				continue
			}
			taskIDs = append(taskIDs, id)
		}

		cp.waitForTasks(taskIDs, batchWaveTimeout)
	}
}

// waitForTasks blocks until every named task has returned (reached a terminal
// state) or the timeout elapses. The task-timeout sweep is the ultimate backstop
// against a task that never returns, so a wave always eventually proceeds.
func (cp *Controlplane) waitForTasks(taskIDs []string, timeout time.Duration) {

	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(batchPollInterval)
	defer ticker.Stop()

	for range ticker.C {
		if time.Now().After(deadline) {
			return
		}

		pending := false
		for _, id := range taskIDs {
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
	AgentID string           `json:"agent_id"`
	TaskID  string           `json:"task_id"`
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
}

// buildJobReport assembles a job's per-agent results from its tasks. A task in a
// terminal state (completed/failed) counts as returned. Total is the job's target
// count: fixed when the job was created: so a batched job (whose later waves'
// tasks do not exist yet) reports complete only once every target has returned,
// not merely the tasks dispatched so far.
func (cp *Controlplane) buildJobReport(job *types.Job) (jobReport, error) {

	tasks, err := cp.storage.ListTasksByJob(job.ID)
	if err != nil {
		return jobReport{}, err
	}

	report := jobReport{Job: job, Agents: []jobAgentResult{}, Total: job.Targets}
	for _, task := range tasks {
		report.Agents = append(report.Agents, jobAgentResult{
			AgentID: task.AgentID,
			TaskID:  task.ID,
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

	report, err := cp.buildJobReport(job)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(report)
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
			if sent[result.AgentID] {
				continue
			}
			if result.Status != types.TaskStatusCompleted && result.Status != types.TaskStatusFailed {
				continue
			}
			sent[result.AgentID] = true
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
		organisationID := middlewares.GetOrganisationIdentifier(r.Context())
		pattern = fmt.Sprintf("events.%s.>", organisationID.String())
	}

	// Subscribe before writing any response, so a subscription failure returns a
	// clean error status rather than a half-open event stream.
	// A buffered channel bridges the NATS callback goroutine to this request
	// goroutine, which is the only one that writes the response.
	// ponytail: a slow client drops events past the buffer; a tail need not be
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
			log.Printf("events replay failed: %v", err)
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

	jobs, err := cp.storage.ListJobs()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	reports := make([]jobReport, 0, len(jobs))
	for _, job := range jobs {
		report, err := cp.buildJobReport(job)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		reports = append(reports, report)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(reports)
}

func main() {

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
			log.Fatalf("Failed to connect to postgres: %v", err)
		}
		defer connectedStore.Close()

		postgresStore = connectedStore
		store = connectedStore
		log.Println("Using postgres storage")
	} else {
		store = storage.NewMemory()
		log.Println("Using in-memory storage")
	}

	messageBus, err := messagebus.NewMessageBus(natsURL)
	if err != nil {
		log.Fatalf("Failed to connect to NATS: %v", err)
	}
	defer messageBus.Close()

	controlplane := NewControlplane(store, messageBus)
	controlplane.SetAgentToken(os.Getenv("AGENT_TOKEN"))
	controlplane.convergeOnSync = os.Getenv("CONVERGE_ON_SYNC") != "false"
	if days, err := strconv.Atoi(os.Getenv("RETENTION_DAYS")); err == nil {
		controlplane.retentionDays = days
	}
	controlplane.sshConfig = sshexec.Config{
		PrivateKeyPath: os.Getenv("KONFIG_SSH_KEY"),
		KnownHostsPath: os.Getenv("KONFIG_SSH_KNOWN_HOSTS"),
	}
	controlplane.applierBinaryPath = os.Getenv("KONFIG_APPLIER_BINARY")
	masterKey, err := secrets.ParseMasterKey(os.Getenv("KONFIG_MASTER_KEY"))
	if err != nil {
		log.Fatalf("KONFIG_MASTER_KEY: %v", err)
	}
	controlplane.masterKey = masterKey
	if masterKey == nil {
		log.Println("secrets disabled (set KONFIG_MASTER_KEY to enable sealed values)")
	}

	// Authentication is only available with postgres storage; in-memory mode
	// keeps the fully-open behaviour used for development.
	if postgresStore != nil {
		config := loadAuthConfig()
		controlplane.EnableAuthentication(postgresStore.DB(), config)
	} else {
		log.Println("authentication disabled (in-memory storage)")
	}

	log.Fatal(controlplane.Start(port))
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

	return variables.ServerServiceConfiguration{
		JwtSigningToken:    os.Getenv("JWT_SIGNING_TOKEN"),
		JwtTokenExpiry:     tokenExpiry,
		GithubClientId:     os.Getenv("GITHUB_CLIENT_ID"),
		GithubClientSecret: os.Getenv("GITHUB_CLIENT_SECRET"),
		GithubCallbackURL:  callbackURL,
		FrontendURL:        frontendURL,
		BasicAuthUser:      os.Getenv("BASIC_AUTH_USER"),
		BasicAuthPassword:  os.Getenv("BASIC_AUTH_PASSWORD"),
	}
}
