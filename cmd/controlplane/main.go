package main

import (
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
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
}

// NewControlplane creates a controlplane backed by the given storage and message bus.
func NewControlplane(store storage.Storage, messageBus *messagebus.MessageBus) *Controlplane {
	return &Controlplane{
		storage:    store,
		messageBus: messageBus,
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
}

// Start subscribes to agent messages and serves the HTTP API until the server stops.
func (cp *Controlplane) Start(port string) error {

	err := cp.messageBus.SubscribeControlplane(cp.handleAgentMessage)
	if err != nil {
		return err
	}

	go cp.watchAgentLiveness()
	go cp.watchDrift()
	go cp.watchTaskTimeouts()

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

	// Public invitation endpoints, addressed by token.
	router.HandleFunc("/invitations/{token}", handlers.GetInvitation(db)).Methods("GET")
	router.HandleFunc("/invitations/{token}/accept", handlers.AcceptInvitation(cfg, db)).Methods("POST")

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

	protected.HandleFunc("/invitations", handlers.ListInvitations(db)).Methods("GET")
	protected.HandleFunc("/invitations", handlers.CreateInvitation(db)).Methods("POST")
	protected.HandleFunc("/invitations/{invitation_id}", handlers.RevokeInvitation(db)).Methods("DELETE")

	protected.HandleFunc("/agents/{id}/teams", handlers.GetAgentTeams(db)).Methods("GET")
	protected.HandleFunc("/agents/{id}/teams", handlers.SetAgentTeams(db)).Methods("PUT")

	protected.HandleFunc("/profiles", handlers.ListProfiles(db)).Methods("GET")
	protected.HandleFunc("/profiles", handlers.CreateProfile(db)).Methods("POST")
	protected.HandleFunc("/profiles/{id}", handlers.GetProfile(db)).Methods("GET")
	protected.HandleFunc("/profiles/{id}", handlers.UpdateProfile(db)).Methods("PATCH")
	protected.HandleFunc("/profiles/{id}", handlers.DeleteProfile(db)).Methods("DELETE")
	protected.HandleFunc("/profiles/{id}/agents", cp.listProfileAgents).Methods("GET")
	protected.HandleFunc("/profiles/{id}/converge", cp.convergeProfile).Methods("POST")
	protected.HandleFunc("/profiles/{id}/test", cp.testProfile).Methods("POST")

	protected.HandleFunc("/values", handlers.ListValues(db)).Methods("GET")
	protected.HandleFunc("/values", handlers.CreateValue(db)).Methods("POST")
	protected.HandleFunc("/values/{id}", handlers.GetValue(db)).Methods("GET")
	protected.HandleFunc("/values/{id}", handlers.UpdateValue(db)).Methods("PATCH")
	protected.HandleFunc("/values/{id}", handlers.DeleteValue(db)).Methods("DELETE")

	protected.HandleFunc("/modules", handlers.ListModules(db)).Methods("GET")
	protected.HandleFunc("/modules", handlers.CreateModule(db)).Methods("POST")
	protected.HandleFunc("/modules/{id}", handlers.GetModule(db)).Methods("GET")
	protected.HandleFunc("/modules/{id}", handlers.UpdateModule(db)).Methods("PATCH")
	protected.HandleFunc("/modules/{id}", handlers.DeleteModule(db)).Methods("DELETE")

	protected.HandleFunc("/organisation/agent-token", handlers.GetAgentToken(db)).Methods("GET")
	protected.HandleFunc("/organisation/agent-token", handlers.RegenerateAgentToken(db)).Methods("POST")

	return router
}

// registerAgentRoutes registers the agent and task API routes on the given router.
func (cp *Controlplane) registerAgentRoutes(router *mux.Router) {

	router.HandleFunc("/agents", cp.listAgents).Methods("GET")
	router.HandleFunc("/agents/{id}", cp.getAgent).Methods("GET")
	router.HandleFunc("/agents/{id}", cp.deleteAgent).Methods("DELETE")
	router.HandleFunc("/agents/{id}/tasks", cp.createTask).Methods("POST")
	router.HandleFunc("/agents/{id}/tasks", cp.listAgentTasks).Methods("GET")
	router.HandleFunc("/agents/{id}/apply", cp.applyConfig).Methods("POST")
	router.HandleFunc("/agents/{id}/test", cp.testAgent).Methods("POST")
	router.HandleFunc("/agents/{id}/state", cp.getAgentState).Methods("GET")
	router.HandleFunc("/agents/{id}/profiles", cp.getAgentProfiles).Methods("GET")
	router.HandleFunc("/tasks/{id}", cp.getTask).Methods("GET")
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

		err := cp.storage.MarkStaleAgentsOffline(cutoff)
		if err != nil {
			log.Printf("Failed to mark stale agents offline: %v", err)
		}
	}
}

// watchTaskTimeouts periodically fails tasks that have been dispatched but never
// reported a result — typically because the target agent went away.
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

func (cp *Controlplane) handleAgentMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeHeartbeat:
		cp.handleHeartbeat(message)
	case types.MessageTypeRegister:
		cp.handleAgentRegistration(message)
	case types.MessageTypeTaskResult:
		cp.handleTaskResult(message)
	}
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

	// A registration means the agent (re)connected: re-issue its desired state.
	cp.converge(agent.ID)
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

	cp.storage.CreateAgent(agent)

	if changed {
		cp.converge(agent.ID)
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
func (cp *Controlplane) converge(agentID string) {

	agent, err := cp.storage.GetAgent(agentID)
	if err != nil {
		log.Printf("Failed to load agent %s for converge: %v", agentID, err)
		return
	}

	state := cp.computeDesiredState(agent)

	cp.dispatchDesiredState(agentID, state)
}

// computeDesiredState is the effective desired state for an agent: every
// organisation profile whose selector matches the agent's facts (rendered with
// those facts), merged in priority order, with the per-agent manual apply
// layered last so it wins a conflict.
func (cp *Controlplane) computeDesiredState(agent *types.Agent) types.DesiredState {

	ordered := []types.DesiredState{}

	if cp.authDB != nil && agent.OrganisationID != uuid.Nil {
		ordered = append(ordered, cp.matchedProfileStates(agent)...)
	}

	manual, err := cp.storage.GetDesiredState(agent.ID)
	if err != nil {
		log.Printf("Failed to load manual desired state for agent %s: %v", agent.ID, err)
	} else {
		ordered = append(ordered, manual)
	}

	return targeting.Merge(ordered)
}

// matchedProfileStates renders each matching profile's document into a desired
// state, in the organisation's priority order.
func (cp *Controlplane) matchedProfileStates(agent *types.Agent) []types.DesiredState {

	profiles, err := queries.ListProfiles(cp.authDB, agent.OrganisationID)
	if err != nil {
		log.Printf("Failed to load profiles for agent %s: %v", agent.ID, err)
		return nil
	}

	vars := cp.templateVars(agent)

	states := []types.DesiredState{}
	for _, profile := range profiles {
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		// Included modules are expanded first; the profile's own document is
		// applied last so it can override what a module produced.
		for _, include := range profile.Includes {
			state, err := cp.renderInclude(agent, include, vars)
			if err != nil {
				log.Printf("Profile %s include %q failed for agent %s: %v", profile.Id, include.Module, agent.ID, err)
				continue
			}
			states = append(states, state)
		}

		state, err := config.Parse([]byte(profile.Document), profile.Format, vars)
		if err != nil {
			log.Printf("Profile %s failed to render for agent %s: %v", profile.Id, agent.ID, err)
			continue
		}
		states = append(states, state)
	}

	return states
}

// renderInclude resolves a module by name and renders it with the agent's
// template context plus a `params` map of the include's arguments (module
// defaults filled in where the include omits them).
func (cp *Controlplane) renderInclude(agent *types.Agent, include types.Include, baseVars map[string]any) (types.DesiredState, error) {

	module, err := queries.GetModuleByName(cp.authDB, agent.OrganisationID, include.Module)
	if err != nil {
		return types.DesiredState{}, err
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

	return config.Parse([]byte(module.Document), module.Format, vars)
}

// templateVars is the Jinja render context for an agent: its facts plus its id
// and name, and the merged `value` data targeted at it.
func (cp *Controlplane) templateVars(agent *types.Agent) map[string]any {

	vars := map[string]any{
		"agent_id": agent.ID,
		"name":     agent.Name,
	}

	for key, value := range agent.Facts {
		vars[key] = value
	}

	vars["value"] = cp.valueFor(agent)

	return vars
}

// valueFor merges the data of every value whose selector matches the agent,
// lowest priority first so higher priority wins a key conflict.
func (cp *Controlplane) valueFor(agent *types.Agent) map[string]string {

	merged := map[string]string{}

	if cp.authDB == nil || agent.OrganisationID == uuid.Nil {
		return merged
	}

	values, err := queries.ListValues(cp.authDB, agent.OrganisationID)
	if err != nil {
		log.Printf("Failed to load values for agent %s: %v", agent.ID, err)
		return merged
	}

	for _, value := range values {
		if !targeting.Matches(agent.Facts, value.Selector) {
			continue
		}
		for key, value := range value.Data {
			merged[key] = value
		}
	}

	return merged
}

// dispatchDesiredState sends the whole desired state to the agent as a single
// state run, so the agent can order the resources by their requisites and
// propagate change between them (a watch restarting a service). It returns the
// created task, or nil when there is nothing to apply or dispatch failed.
func (cp *Controlplane) dispatchDesiredState(agentID string, state types.DesiredState) []*types.Task {

	if state.IsEmpty() {
		return []*types.Task{}
	}

	task, err := cp.dispatchStateRun(agentID, state, false)
	if err != nil {
		log.Printf("Failed to dispatch state run to agent %s: %v", agentID, err)
		return []*types.Task{}
	}

	return []*types.Task{task}
}

// dispatchStateRun sends a state task carrying the whole desired state. When
// test is true the agent reports what would change without writing anything.
func (cp *Controlplane) dispatchStateRun(agentID string, state types.DesiredState, test bool) (*types.Task, error) {

	payload := map[string]interface{}{
		"state": state,
		"test":  test,
	}

	return cp.dispatchTask(agentID, "state", payload)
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
				cp.converge(agent.ID)
			}
		}
	}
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
		task.Error = errorMessage
	} else {
		task.Status = types.TaskStatusCompleted
		if result, ok := payload["result"].(string); ok {
			task.Result = result
		}
	}

	cp.storage.UpdateTask(task)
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

	task, err := cp.dispatchTask(agentID, request.TaskType, request.Payload)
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

	format := r.URL.Query().Get("format")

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
	templateVars := cp.templateVars(agent)

	operatorVars, err := parseOperatorVars(r.URL.Query().Get("vars"))
	if err != nil {
		http.Error(w, "invalid vars parameter: "+err.Error(), http.StatusBadRequest)
		return
	}
	for key, value := range operatorVars {
		templateVars[key] = value
	}

	state, err := config.Parse(document, format, templateVars)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	err = cp.storage.SetDesiredState(agentID, state)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	tasks := cp.dispatchDesiredState(agentID, state)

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

	err := cp.storage.DeleteAgent(agentID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.WriteHeader(http.StatusNoContent)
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
	// the per-agent override, not just the manually-applied layer.
	state := cp.computeDesiredState(agent)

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

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(state)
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

	task, err := cp.dispatchStateRun(agentID, state, true)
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

// listProfileAgents returns the agents in the caller's organisation whose facts
// currently match the given profile's selector.
func (cp *Controlplane) listProfileAgents(w http.ResponseWriter, r *http.Request) {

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

	matched := []*types.Agent{}
	for _, agent := range agents {
		if agent.OrganisationID == organisationID && targeting.Matches(agent.Facts, profile.Selector) {
			matched = append(matched, agent)
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(matched)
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

		cp.converge(agent.ID)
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

		task, err := cp.dispatchStateRun(agent.ID, state, true)
		if err != nil {
			log.Printf("Failed to dispatch test run to agent %s: %v", agent.ID, err)
			continue
		}
		previews[agent.ID] = task.ID
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(previews)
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
// marked failed immediately when publishing does not succeed.
func (cp *Controlplane) dispatchTask(agentID string, taskType string, payload map[string]interface{}) (*types.Task, error) {

	// ponytail: running means dispatched; the agent does not ack that it started.
	task := &types.Task{
		ID:        uuid.New().String(),
		AgentID:   agentID,
		TaskType:  taskType,
		Payload:   payload,
		Status:    types.TaskStatusRunning,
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
	}
}
