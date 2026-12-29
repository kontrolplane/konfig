package controlplane

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/kontrolplane/konfig/internal/controlplane/advisories"
	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/internal/controlplane/githubapp"
	"github.com/kontrolplane/konfig/internal/controlplane/gitsync"
	"github.com/kontrolplane/konfig/internal/controlplane/orgsecrets"
	"github.com/kontrolplane/konfig/internal/controlplane/reactor"
	"github.com/kontrolplane/konfig/internal/controlplane/render"
	"github.com/kontrolplane/konfig/internal/controlplane/sshfleet"
	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/sshexec"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
)

// Cadences and bounds. driftCheckInterval is the default drift-check cadence,
// overridden by DRIFT_INTERVAL (seconds) and disabled by 0. Batch pacing is
// fixed rather than per-request; make it tunable if a fleet needs it.
// jobStreamPollInterval is how often the SSE stream re-reads a job's tasks,
// bounding the first-result latency `konfig run` can show, so it is short: the
// read is one indexed query per open stream per tick. That is polling rather
// than pub/sub, worth revisiting if streams-per-controlplane grows.
const (
	defaultPort    = "8080"
	defaultNatsURL = "nats://localhost:4222"

	livenessCheckInterval = 10 * time.Second

	// Derived from the agent's beat rather than chosen here: the two used to be
	// unexported constants in different packages with a 2.31-beat margin between
	// them and nothing able to see both, so raising the heartbeat interval to cut
	// ingest load silently marked the whole fleet offline - and an offline agent
	// is excluded from the drift sweep, which turned a load fix into a converge
	// outage. See pkg/types/cadence.go.
	agentOfflineAfter = types.AgentOfflineAfter

	driftCheckInterval = 5 * time.Minute

	taskTimeoutCheckInterval = 30 * time.Second
	taskTimeout              = 5 * time.Minute

	batchPollInterval = 500 * time.Millisecond
	batchWaveTimeout  = 2 * time.Minute

	jobStreamPollInterval = 100 * time.Millisecond
	jobStreamMaxDuration  = taskTimeout + time.Minute
)

// Controlplane serves the API, tracks the fleet, and dispatches converges.
//
// Four fields are nil until EnableAuthentication builds them, because they are
// org-scoped and postgres-backed: authDB and authConfig (a nil authDB means
// authentication is off and every route is served without a session), reactors,
// gitsync, and secrets, which opens sealed and referenced values while
// rendering a host's state and scrubs what it opened out of anything the agent
// sends back. The rest are never nil: render falls back to rendering only
// manually pushed state without a database, an ssh Runner with no identity
// matches no hosts, and an unconfigured githubApp reports Configured() == false,
// which is what a deployment cloning only public repos or local paths runs with.
//
// metrics accumulates request, agent, converge and sweep numbers as they
// happen, so a /metrics scrape never walks a table. render owns the sweep cache
// that keeps a thousand agents in one organisation from each re-reading its
// configuration, and githubApp caches installation tokens and the install URL
// so a sweep does not re-mint them. events buffers fleet events on their way to
// the bus so publishing never runs on the ingest goroutine (see emitEvent),
// cancelled marks batched jobs that should stop before their next wave, and
// dispatched is the partial-converge baseline of what each agent was last sent.
//
// planLocks serialises plans per organisation. A plan clones a repo from
// somebody else's git host and any org member can ask for one, so without it a
// CI job that plans on every push, or a refreshed browser tab, piles up
// concurrent clones against a rate-limited forge; the lock is about the clone
// rather than about consistency. config is read from the environment once in
// Run, having previously been seven fields poked in one at a time after
// construction, which made their required ordering - all of them before
// EnableAuthentication - something you could only learn by getting it wrong.
// advisories is off unless the deployment turns it on, because asking sends the
// fleet's software inventory to a third party.
type Controlplane struct {
	storage    storage.Storage
	messageBus *messagebus.MessageBus

	metrics *metrics
	render  *render.Renderer

	cancelMu  sync.RWMutex
	cancelled map[string]bool

	events chan *types.Event
	config Config

	// stop is closed once, by Shutdown, and every background loop selects on it.
	// The loops used to be `for range ticker.C` with no way out, so a SIGTERM
	// killed them wherever they happened to be - mid-sweep, mid-rollout,
	// mid-orchestration - and an orchestration run interrupted that way stays at
	// "running" forever, because executeOrchestration is the only thing that ever
	// writes its terminal status.
	stop     chan struct{}
	stopOnce sync.Once
	// ctx is the same signal as stop, in the shape the database layer takes. It
	// is what every query made on konfig's own behalf - a sweep, a schedule, an
	// agent's heartbeat, the retention prune - carries, so stopping does not just
	// stop the loops between ticks but cancels the query one of them is sitting
	// on. Request-driven work carries the request's context instead; this is for
	// the work no request is waiting for, including the work a request starts and
	// deliberately does not wait for.
	ctx    context.Context
	cancel context.CancelFunc
	// eventsDone closes when publishEvents has drained the queue, so shutdown can
	// wait for the events already accepted to actually reach the bus.
	eventsDone chan struct{}
	// eventsMu guards sending on and closing the queue. See emitEvent.
	eventsMu     sync.RWMutex
	eventsClosed bool

	authDB     *sql.DB
	authConfig variables.ServerServiceConfiguration

	reactors   *reactor.Engine
	ingest     *ingest
	dispatched *dispatchTracker
	planLocks  sync.Map
	gitsync    *gitsync.Syncer
	ssh        *sshfleet.Runner
	secrets    *orgsecrets.Resolver
	githubApp  *githubapp.App
	advisories *advisories.Client
}

// dispatchMode selects how much of an agent's desired state a converge sends
// and how the agent treats it. Full sends everything and checks every resource,
// for converges that must do real work now: the drift check, a reactor firing,
// an explicit operator converge. Fast sends everything but lets the agent skip
// the check pass when it already converged this exact state clean, for
// reconnect and heartbeat re-dispatches. Partial sends only the resources that
// changed since the last dispatch plus their requisite closure, for
// config-change dispatches such as a manual apply or a profile converge.
type dispatchMode int

const (
	dispatchFull dispatchMode = iota
	dispatchFast
	dispatchPartial
)

// NewControlplane creates a controlplane backed by the given storage and
// message bus. The ssh, render and githubApp placeholders are replaced by
// EnableAuthentication once the configuration and database exist; until then
// each is in the state a controlplane without one should be in, which is why
// none of them is nil. The event drain runs for the life of the process, and
// with no bus (unit tests) emitEvent returns before queueing anything.
func NewControlplane(store storage.Storage, messageBus *messagebus.MessageBus) *Controlplane {
	ctx, cancel := context.WithCancel(context.Background())
	cp := &Controlplane{
		ctx:        ctx,
		cancel:     cancel,
		storage:    store,
		messageBus: messageBus,
		events:     make(chan *types.Event, eventQueueSize),
		stop:       make(chan struct{}),
		eventsDone: make(chan struct{}),
		dispatched: newDispatchTracker(),
		config:     Config{DriftInterval: driftCheckInterval},
		metrics:    newMetrics(),
		ssh:        sshfleet.New(nil, nil, store, sshexec.Config{}, ""),
		render:     render.New(nil, store, nil),
		githubApp:  githubapp.New("", ""),
	}

	if messageBus != nil {
		panics.Go("event publisher", cp.publishEvents)
	} else {
		// Nothing will drain the queue, so nothing should wait for it to drain.
		close(cp.eventsDone)
	}

	return cp
}

// Config is what a deployment chooses. Run reads it from the environment; every
// field has a working zero value, and Configure must be called before
// EnableAuthentication, which builds the subsystems that read it.
//
// AgentToken, when non-empty, is the shared secret an agent must present in its
// register and heartbeat messages before it is admitted to the fleet.
// ConvergeOnSync converges an org's online agents after a git sync that changed
// anything, so a merged change rolls out immediately; CONVERGE_ON_SYNC=false
// disables it and the drift check then applies changes. RetentionDays
// (RETENTION_DAYS, when > 0) prunes task, job and orchestration-run history
// older than that many days on an hourly sweep, and 0 keeps everything.
// DriftInterval (DRIFT_INTERVAL, seconds) is how often desired state is
// re-applied to every online agent; 0 turns the drift check off entirely,
// leaving converges to git sync, reactors and schedules, so self-healing only
// happens when one of those fires.
//
// SSH is the controlplane's identity for agentless hosts, and when unset
// ssh_host inventory is not dispatched to. ApplierBinaryPath
// (KONFIG_APPLIER_BINARY) is the agent binary copied to an ssh_host to converge
// it agentlessly; empty disables ssh converge while ping and command still
// work, and the host must match the binary's OS and architecture. MasterKey
// (KONFIG_MASTER_KEY, base64 32 bytes) encrypts each org's sealing private key
// at rest, and when nil secrets are disabled: ENC[...] values are dispatched
// as-is and never open.
type Config struct {
	AgentToken        string
	ConvergeOnSync    bool
	RetentionDays     int
	DriftInterval     time.Duration
	SSH               sshexec.Config
	ApplierBinaryPath string
	MasterKey         []byte
}

// Configure applies a deployment's configuration. Call it before
// EnableAuthentication: the subsystems built there read it.
func (cp *Controlplane) Configure(cfg Config) {
	cp.config = cfg
}

// SetAgentToken sets the shared secret agents must present to be admitted. An
// empty token disables the check (development default).
func (cp *Controlplane) SetAgentToken(token string) {
	cp.config.AgentToken = token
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

// secretsDisabled is the resolver a controlplane with no configured one uses:
// no master key, so sealed values stay sealed while env:// and file:// still
// resolve. That is the documented "secrets are off" behaviour, and it is what a
// controlplane assembled without a database has always done.
var secretsDisabled = orgsecrets.New(nil, audit.NewRecorder(nil), nil)

// resolver returns the configured secret resolver, or the disabled one.
//
// An accessor rather than a field read because a Resolver owns caches and three
// mutexes now, which makes it a pointer - and a pointer has a nil state where
// the old value type had a working zero one. Tests assemble a Controlplane by
// hand and must keep getting a resolver that behaves, so the nil case is
// answered here once instead of at seven call sites.
func (cp *Controlplane) resolver() *orgsecrets.Resolver {
	if cp.secrets == nil {
		return secretsDisabled
	}
	return cp.secrets
}

// jobForTrigger records a one-agent job for automated work, returning its id (or
// "" when it could not be recorded, which must not stop the work). It is what
// makes a reactor's converge visible in /jobs and on the job event stream rather
// than only in one agent's task history.
func (cp *Controlplane) jobForTrigger(ctx context.Context, organisationId uuid.UUID, function, trigger, agentId string) string {

	job := &types.Job{
		Id:             uuid.New().String(),
		OrganisationId: organisationId,
		Trigger:        trigger,
		Function:       function,
		Targets:        1,
		CreatedAt:      time.Now(),
	}
	if err := cp.storage.CreateJob(ctx, job); err != nil {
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
//
// The outcome is counted here rather than at each refusal path, so a new one
// cannot be added without being counted: a refused agent is the shape an
// impersonation attempt takes, and it produces no HTTP status to alert on.
func (cp *Controlplane) authorizeAgent(ctx context.Context, agentId string, payload map[string]interface{}) (uuid.UUID, bool) {
	organisationId, authorized := cp.decideAgentAuth(ctx, agentId, payload)
	cp.metrics.observeAgentAuth(authorized)
	return organisationId, authorized
}

// decideAgentAuth resolves an agent's organisation and whether it is admitted,
// in the order authorizeAgent describes. The global-token fallback compares in
// constant time: the comparison is against a shared secret, and `==` on a
// secret is the kind of thing that is correct until the secret changes shape.
func (cp *Controlplane) decideAgentAuth(ctx context.Context, agentId string, payload map[string]interface{}) (uuid.UUID, bool) {

	token, _ := payload["token"].(string)

	if organisationId, enrolled, ok := cp.identityFor(ctx, agentId, token); enrolled {
		if !ok {
			slog.Warn("rejecting agent: credential does not match the enrolled identity",
				slog.String("agent_id", agentId))
		}
		return organisationId, ok
	}

	if cp.authDB != nil {
		organisationId, err := queries.OrganisationByAgentToken(ctx, cp.authDB, token)
		if err != nil {
			slog.Error("resolving agent token failed", slog.Any("error", err))
		}
		if organisationId != uuid.Nil {
			return organisationId, true
		}
	}

	if cp.config.AgentToken == "" {
		return uuid.Nil, true
	}

	return uuid.Nil, subtle.ConstantTimeCompare([]byte(token), []byte(cp.config.AgentToken)) == 1
}

// EnableAuthentication turns on GitHub-auth and the org/teams/users/invitations
// API, backed by the given database and configuration.
func (cp *Controlplane) EnableAuthentication(db *sql.DB, cfg variables.ServerServiceConfiguration) {
	cp.authDB = db
	cp.authConfig = cfg
	cp.githubApp = githubapp.New(cfg.GithubAppId, cfg.GithubAppPrivateKey)
	cp.gitsync = gitsync.New(cp.ctx, db, cfg, cp.githubApp, cp.auditor(), cp, cp.config.ConvergeOnSync)
	cp.reactors = reactor.NewEngine(db, cp.auditor(), cp)
	cp.secrets = orgsecrets.New(db, cp.auditor(), cp.config.MasterKey)
	cp.ssh = sshfleet.New(db, cp, cp.storage, cp.config.SSH, cp.config.ApplierBinaryPath)
	cp.render = render.New(db, cp.storage, cp.secrets)
	cp.advisories = advisories.New()

	cp.dispatched.restore(cp.ctx, db)
}

// Start subscribes to agent messages and serves the HTTP API until the server stops.
func (cp *Controlplane) Start(port string) error {

	// The event stream belongs to the controlplane: it is the only thing that
	// publishes to it or reads it back.
	cp.messageBus.EnsureEventStream()

	// Agent messages are queued rather than handled on the bus goroutine; see
	// ingest.go for why. Started here rather than in the constructor so a
	// controlplane built for a unit test - which calls handleAgentMessage
	// directly - starts no workers.
	cp.ingest = startIngest(func(message *types.Message) { cp.handleAgentMessage(cp.ctx, message) })

	err := cp.messageBus.SubscribeControlplane(cp.ingest.submit)
	if err != nil {
		return err
	}

	err = cp.messageBus.RespondArtifacts(func(request *types.ArtifactRequest) *types.ArtifactReply {
		return cp.handleArtifactRequest(cp.ctx, request)
	})
	if err != nil {
		return err
	}

	err = cp.messageBus.RespondEnrolments(func(request *types.EnrolRequest) *types.EnrolReply {
		return cp.handleEnrolment(cp.ctx, request)
	})
	if err != nil {
		return err
	}

	panics.Go("agent liveness watcher", func() { cp.watchAgentLiveness(cp.ctx) })
	if cp.config.DriftInterval > 0 {
		panics.Go("drift watcher", func() { cp.watchDrift(cp.ctx) })
	} else {
		slog.Info("drift check disabled (DRIFT_INTERVAL=0); converges run on git sync, reactors, and schedules only")
	}
	panics.Go("task timeout watcher", func() { cp.watchTaskTimeouts(cp.ctx) })
	if cp.authDB != nil {
		panics.Go("git sync watcher", cp.gitsync.Watch)
		panics.Go("git source bootstrap", cp.gitsync.BootstrapSource)
		panics.Go("agent token bootstrap", cp.gitsync.BootstrapAgentToken)
		panics.Go("schedule watcher", func() { cp.watchSchedules(cp.ctx) })
		if cp.config.RetentionDays > 0 {
			panics.Go("retention watcher", func() { cp.watchRetention(cp.ctx) })
		}
		if err := cp.startReactorEngine(); err != nil {
			return err
		}
	}

	router := cp.buildRouter()
	cors := corsMiddleware(allowedOrigins(cp.authConfig))

	// A configured server rather than http.ListenAndServe.
	//
	// ListenAndServe builds an http.Server with every timeout at zero, which
	// means no timeout at all: a connection that sends headers one byte at a
	// minute holds a goroutine and a file descriptor indefinitely, and nothing
	// bounds how long a request may take. The static console server four
	// hundred lines away already sets ReadHeaderTimeout, so this was an omission
	// on the API that dispatches fleet-wide commands rather than a decision.
	//
	// WriteTimeout is the one that needs care: it is the only one an SSE stream
	// would trip over, because a stream is by design a response that stays open.
	// The streams enforce their own duration caps, so this is set deliberately
	// generously - long enough not to cut a legitimate stream, short enough that
	// a stuck response is eventually reclaimed.
	server := &http.Server{
		Addr:              ":" + port,
		Handler:           cp.instrument(router, middlewares.Recover(middlewares.LimitBody(cors(router)))),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	serving := make(chan error, 1)
	go func() {
		defer panics.Guard("http listener")
		serving <- server.ListenAndServe()
	}()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(signals)

	slog.Info("controlplane starting", slog.String("port", port))

	select {
	case err := <-serving:
		// The listener failed on its own - a port already bound, usually. There
		// is nothing to drain, but the background loops are still running and
		// the caller is about to return.
		cp.Shutdown(shutdownGrace)
		return err

	case received := <-signals:
		slog.Info("controlplane stopping", slog.String("signal", received.String()))
	}

	// Stop accepting, let in-flight requests finish, then stop everything
	// behind them. The order matters: a request still being served may emit an
	// event or dispatch a task, so the queues have to outlive the handlers.
	graceful, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()

	if err := server.Shutdown(graceful); err != nil {
		slog.Warn("some connections did not close in time", slog.Any("error", err))
	}

	cp.Shutdown(shutdownGrace)
	return nil
}

// Timeouts for the API server and for stopping it.
//
// readTimeout covers the whole request including the body, so it bounds the
// upload of an HCL document or a file. writeTimeout has to clear the slowest
// legitimate response: a plan against a large repository, or a vulnerability
// report that fetches advisory details.
const (
	readTimeout  = 60 * time.Second
	writeTimeout = 5 * time.Minute
	// shutdownGrace is how long a stop waits for in-flight work. Systemd's
	// default TimeoutStopSec is 90 seconds and docker's default stop timeout is
	// 10, so this sits under the shorter of the two: a drain that outlives its
	// supervisor's patience is a SIGKILL, which is the thing being avoided.
	shutdownGrace = 8 * time.Second
)

// Shutdown stops the background loops and drains the event queue.
//
// Safe to call more than once and from more than one goroutine, because the
// error path in Start calls it and so does the signal path.
//
// The context is cancelled last, after the drain rather than with it. A message
// that reached the ingest queue has already been taken off the bus, so its
// handler's writes have to be allowed to land - cancelling first would fail
// every one of them and lose exactly the results the drain exists to keep. What
// the cancel then covers is the work still running when the grace is up: the
// query a background loop is sitting on, which used to hold its connection until
// the process died.
func (cp *Controlplane) Shutdown(grace time.Duration) {
	cp.stopOnce.Do(func() {
		// The order here is the whole of it, and each step exists because the
		// one after it would otherwise destroy work the one before it saved.
		//
		// 1. Stop the background loops, so nothing new is started.
		close(cp.stop)

		// 2. Stop inbound delivery and let the callbacks already running finish.
		//    Subscriptions only - the connection has to stay open, because step 4
		//    still has events to publish on it.
		//
		//    Without this the shards below were closed while nats.go was still
		//    delivering, so every heartbeat and result arriving during the
		//    shutdown window hit a send on a closed channel: recovered by the
		//    handler guard, logged as a stack trace, and lost - which is exactly
		//    what draining was added to prevent.
		if cp.messageBus != nil {
			cp.messageBus.DrainSubscriptions(grace)
		}

		// 3. Finish the messages already queued. Handling a result emits events,
		//    so this has to happen while the event queue is still open.
		if cp.ingest != nil {
			cp.ingest.stop()
		}

		// 4. Close the event queue, which is what ends publishEvents once it has
		//    drained. Under the lock, so a producer cannot be mid-send.
		cp.eventsMu.Lock()
		cp.eventsClosed = true
		close(cp.events)
		cp.eventsMu.Unlock()
	})

	select {
	case <-cp.eventsDone:
	case <-time.After(grace):
		slog.Warn("the event queue did not drain before the shutdown deadline")
	}

	cp.cancel()
}

// buildRouter assembles the HTTP routes. When authentication is enabled, the
// agent/task routes and the org/teams/users/invitations routes are guarded by
// the JWT middleware; the OAuth endpoints, invitation preview/accept, and the
// health check stay public. Without authentication every route is open.
//
// Public alongside /health are the Prometheus scrape target, the build identity
// an operator checks mid-rollout - which also lets a console notice it is
// talking to a controlplane older than the one it was built against - and the
// sign-in methods this deployment offers, registered in every mode because it
// is read before a session exists, so the login page offers what actually works
// here instead of a GitHub button on a stack with no OAuth app. Basic login is
// registered only when configured (BASIC_AUTH_USER/PASSWORD), invitations are
// addressed by token, and the git-source webhook URL carries the org's webhook
// secret as a capability URL so a forge push can trigger a sync without one.
//
// Several groups are deliberately read-only. The audit log is appended on the
// request path and pruned by retention, so it has no write or delete route.
// Profiles, values and modules, and likewise reactors, orchestrations, schedules
// and ssh inventory, are managed as code in a git source (konfig.hcl) and
// reconciled by the controlplane: listing is enough to inspect what synced and
// the repo is the detail view, though running an orchestration stays an API
// action, being a trigger rather than a definition. Agent identities read
// org-scoped while approving and revoking are manager-only, since approving an
// agent admits it to the organisation's rendered state. A plan sits beside the
// git source rather than under it because it reads a ref and writes nothing:
// the point is to run it on a branch that has not been synced and never will be
// until it merges.
func (cp *Controlplane) buildRouter() *mux.Router {

	router := mux.NewRouter()

	// /health is liveness: the process is up and serving. It deliberately checks
	// nothing else, because a controlplane whose database is briefly away should
	// be waited for rather than killed and restarted into the same outage.
	router.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}).Methods("GET")

	// /readyz is readiness: can this instance actually do its job.
	//
	// There was no such endpoint, so the only probe available answered 200
	// unconditionally - and the repo's own alert text says what that costs: "a
	// controlplane with a dead NATS connection serves a perfectly healthy
	// /health". Under an orchestrator that instance stays in the load-balancer
	// rotation forever, accepting requests it cannot dispatch, while a healthy
	// replica sits beside it.
	//
	// The two dependencies that make the difference between serving and
	// pretending: the bus carries every dispatch and every result, and the
	// database is where all of it lands.
	router.HandleFunc("/readyz", cp.readyHandler).Methods("GET")

	router.HandleFunc("/metrics", cp.metricsHandler).Methods("GET")

	router.HandleFunc("/version", cp.versionHandler).Methods("GET")

	router.HandleFunc("/authentication/methods", cp.authenticationMethods).Methods("GET")

	if cp.authDB == nil {
		cp.registerAgentRoutes(router)
		return router
	}

	db := cp.authDB
	cfg := cp.authConfig

	router.HandleFunc("/authentication/github", handlers.GithubLogin(cfg)).Methods("GET")
	router.HandleFunc("/authentication/github/callback", handlers.GithubCallback(cfg, db)).Methods("GET")
	router.HandleFunc("/authentication/logout", handlers.Logout()).Methods("POST")

	if cfg.BasicAuthUser != "" && cfg.BasicAuthPassword != "" {
		router.HandleFunc("/authentication/login", handlers.BasicLogin(cfg, db)).Methods("POST")
	}

	router.HandleFunc("/invitations/{token}", handlers.GetInvitation(db)).Methods("GET")
	router.HandleFunc("/invitations/{token}/accept", handlers.AcceptInvitation(cfg, db)).Methods("POST")

	router.HandleFunc("/git-source/webhook/{secret}", cp.gitsync.WebhookHandler).Methods("POST")

	protected := router.NewRoute().Subrouter()
	protected.Use(middlewares.AuthenticationMiddleware(cfg))

	// Before registerAgentRoutes, and that is load-bearing.
	//
	// gorilla/mux matches in registration order and /agents/{id} has no pattern
	// on it, so a literal registered after it is shadowed: GET /agents/enrolments
	// landed in getAgent and answered "agent not found". The route was dead and
	// `konfig enrolments` was broken end to end, with nothing covering it. The
	// two literals inside registerAgentRoutes (/agents/tasks/latest and
	// /agents/converge-summary) sit above /agents/{id} for the same reason; this
	// one was registered twenty lines further down and missed it.
	protected.HandleFunc("/agents/enrolments", cp.listEnrolments).Methods("GET")

	cp.registerAgentRoutes(protected)

	protected.HandleFunc("/user", handlers.GetUser(db)).Methods("GET")
	protected.HandleFunc("/user", handlers.UpdateUser(cfg, db)).Methods("PATCH")

	protected.HandleFunc("/organisation/members", handlers.GetMembers(db)).Methods("GET")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.UpdateMemberRole(db)).Methods("PATCH")
	protected.HandleFunc("/organisation/members/{user_id}", handlers.RemoveMember(db)).Methods("DELETE")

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

	protected.HandleFunc("/agents/{id}/enrolment", cp.acceptEnrolment).Methods("POST")
	protected.HandleFunc("/agents/{id}/enrolment", cp.revokeEnrolment).Methods("DELETE")

	protected.HandleFunc("/agents/{id}/teams", handlers.GetAgentTeams(db)).Methods("GET")
	protected.HandleFunc("/agents/{id}/teams", handlers.SetAgentTeams(db)).Methods("PUT")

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
	protected.HandleFunc("/plan", cp.planRef).Methods("POST")
	protected.HandleFunc("/git-source/github/install", cp.gitsync.GithubAppInstallHandler).Methods("GET")
	protected.HandleFunc("/git-source/github/setup", cp.gitsync.GithubAppSetupHandler).Methods("GET")

	protected.HandleFunc("/reactors", handlers.ListReactors(db)).Methods("GET")
	protected.HandleFunc("/reactors/{id}", handlers.GetReactor(db)).Methods("GET")

	protected.HandleFunc("/orchestrations", handlers.ListOrchestrations(db)).Methods("GET")
	protected.HandleFunc("/orchestrations/{id}", handlers.GetOrchestration(db)).Methods("GET")
	protected.HandleFunc("/orchestrations/{id}/run", cp.runOrchestration).Methods("POST")
	protected.HandleFunc("/orchestration-runs", cp.listOrchestrationRuns).Methods("GET")
	protected.HandleFunc("/orchestration-runs/{id}", cp.getOrchestrationRun).Methods("GET")

	protected.HandleFunc("/schedules", handlers.ListSchedules(db)).Methods("GET")
	protected.HandleFunc("/schedules/{id}", handlers.GetSchedule(db)).Methods("GET")

	protected.HandleFunc("/ssh-hosts", handlers.ListSSHHosts(db)).Methods("GET")

	protected.HandleFunc("/organisation/agent-token", handlers.GetAgentToken(db)).Methods("GET")
	protected.HandleFunc("/organisation/agent-token", handlers.RegenerateAgentToken(db)).Methods("POST")

	protected.HandleFunc("/organisation/sealing-key", cp.getSealingKey).Methods("GET")

	return router
}

// registerAgentRoutes registers the agent and task API routes on the given router.
// Both inventory routes are reads: the first is the installed-package list a
// `query packages` collected, the second a relay of what advisory data says
// about it, which changes nothing (see inventory.go).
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
	router.HandleFunc("/agents/{id}/inventory", cp.listInventory).Methods("GET")
	router.HandleFunc("/vulnerabilities", cp.vulnerabilities).Methods("GET")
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
//
// Cookie-based auth needs a concrete origin rather than "*", plus credentials,
// and Authorization has to be an allowed header because the browser's
// username/password sign-in is HTTP Basic - without it the preflight fails and
// the console has no way in on a deployment with no GitHub OAuth app.
//
// What it no longer does is echo whatever Origin it was sent. Reflecting an
// arbitrary origin alongside Access-Control-Allow-Credentials names every
// website on the internet as a trusted caller for authenticated requests. The
// browser's SameSite default blocks the obvious version of that attack today,
// which is the only reason this was not already being exploited - a policy that
// depends on a browser default is one browser release away from not holding.
//
// The console's origin is known: FRONTEND_URL is already configured, because the
// OAuth flow redirects back to it. Anything else gets no CORS headers at all,
// which is a refusal the browser enforces rather than one this has to police.
func corsMiddleware(allowed []string) func(http.Handler) http.Handler {
	permitted := map[string]bool{}
	for _, origin := range allowed {
		if trimmed := strings.TrimRight(strings.TrimSpace(origin), "/"); trimmed != "" {
			permitted[trimmed] = true
		}
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimRight(r.Header.Get("Origin"), "/")

			// No Origin at all is a non-browser caller - curl, the cli, an agent
			// - which CORS does not apply to and which needs no headers.
			if origin != "" && permitted[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
				// Caches key on the origin, so a response for one is never
				// served to another.
				w.Header().Add("Vary", "Origin")
			}

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// allowedOrigins is where the console is served from.
//
// FRONTEND_URL is the deployment's answer and is always included. The dev stack
// serves the console from vite on another port than the one FRONTEND_URL names
// in some setups, so KONFIG_EXTRA_ORIGINS takes a comma-separated list for
// deployments that genuinely have more than one - naming them beats going back
// to reflecting anything that asks.
func allowedOrigins(config variables.ServerServiceConfiguration) []string {

	origins := []string{config.FrontendURL}
	for _, extra := range strings.Split(os.Getenv("KONFIG_EXTRA_ORIGINS"), ",") {
		if trimmed := strings.TrimSpace(extra); trimmed != "" {
			origins = append(origins, trimmed)
		}
	}
	return origins
}

// taskResultText is the prose a task result event carries in `result`.
//
// A converge no longer sends its report twice: the agent leaves `result` empty
// and the text lives in the structured report (internal/agent resultPayload),
// and every reader of the tasks table coalesces `report->>'text'` over
// `result`. The two events built from a task did not, so every state.result and
// job.returned for a converge went out with an empty result - the events page
// showed a bare "converged" beside `result: ""`, and a subscriber shipping
// converge reports elsewhere received none. The report has already been through
// the resolver's Scrub by the time it is stored, so its text is as safe to
// publish as `result` was.
func taskResultText(task types.Task) string {
	if task.Result != "" || len(task.Report) == 0 {
		return task.Result
	}
	var report struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(task.Report, &report); err != nil {
		return ""
	}
	return report.Text
}

// watchAgentLiveness marks agents offline once they stop heartbeating. An
// offline event is emitted for each agent about to flip before the bulk mark,
// so the events name the agents that went away.
func (cp *Controlplane) watchAgentLiveness(ctx context.Context) {

	ticker := time.NewTicker(livenessCheckInterval)
	defer ticker.Stop()

	for {
		select {
		case <-cp.stop:
			return
		case <-ticker.C:
		}

		cutoff := time.Now().Add(-agentOfflineAfter)

		if agents, err := cp.storage.ListAgents(ctx); err == nil {
			for _, agent := range agents {
				if agent.Status == types.AgentStatusOnline && agent.LastSeen.Before(cutoff) {
					cp.emitEvent("agent", "offline", agent.Id, agent.OrganisationId, nil)
				}
			}
		}

		err := cp.storage.MarkStaleAgentsOffline(ctx, cutoff)
		if err != nil {
			slog.Error("failed to mark stale agents offline", slog.Any("error", err))
		}
	}
}

// watchTaskTimeouts periodically fails tasks that have been dispatched but never
// reported a result: typically because the target agent went away.
// Such an agent is otherwise invisible in an outcome count, the task having no
// result to be counted from.
func (cp *Controlplane) watchTaskTimeouts(ctx context.Context) {

	ticker := time.NewTicker(taskTimeoutCheckInterval)
	defer ticker.Stop()

	for {
		select {
		case <-cp.stop:
			return
		case <-ticker.C:
		}

		cutoff := time.Now().Add(-taskTimeout)

		failed, err := cp.storage.FailStaleTasks(ctx, cutoff, "task timed out: no result from agent")
		if err != nil {
			slog.Error("task timeout sweep failed", slog.Any("error", err))
			continue
		}
		if failed > 0 {
			slog.Info("failed timed-out tasks", slog.Int("count", failed))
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
// With no message bus (unit tests) there is nothing to publish to, and a fleet
// event is never worth a panic; a full queue means the stream is behind by a
// whole buffer, and dropping is the honest failure, the alternative being to
// hold up the fleet's ingest to deliver a notification.
func (cp *Controlplane) emitEvent(category, name, agentId string, orgId uuid.UUID, data map[string]interface{}) {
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
	// Held while sending, not checked before it.
	//
	// Shutdown closes this queue, and a send on a closed channel is a panic
	// rather than an error. A check-then-send would still be a race - every
	// goroutine Shutdown does not wait for, which is most of them, can pass the
	// check and then be preempted while the close happens - and checking cp.stop
	// specifically was worse than useless: stop is closed first, so it dropped
	// precisely the events belonging to the in-flight messages that the drain
	// ordering exists to preserve.
	//
	// A read lock instead. Producers hold it across the send, Shutdown takes the
	// write lock to close, so the two cannot interleave. Cheap: the send is
	// non-blocking, so the lock is held for a channel op and nothing else.
	cp.eventsMu.RLock()
	defer cp.eventsMu.RUnlock()

	if cp.eventsClosed {
		return
	}

	select {
	case cp.events <- event:
		cp.metrics.observeEvent(category)
	default:
		// Counted as well as logged. A dropped event is a reactor that never
		// fires, so the fleet quietly stops acting on itself under exactly the
		// load that makes acting most useful - and a log line nobody is tailing
		// is not a signal anything can alert on.
		cp.metrics.observeEventDropped()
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
	// Ranging rather than selecting on stop, deliberately: the queue is closed by
	// Shutdown, and ranging a closed channel drains what is already in it before
	// ending. An event accepted into the queue has already been reported to its
	// caller as published, so dropping it on shutdown would make the stream lie
	// about the last few seconds before a restart.
	defer close(cp.eventsDone)

	for event := range cp.events {
		if err := cp.messageBus.PublishEvent(event); err != nil {
			slog.Error("failed to publish event", slog.String("category", event.Category), slog.String("event", event.Name), slog.Any("error", err))
		}
	}
}

func (cp *Controlplane) handleAgentMessage(ctx context.Context, message *types.Message) {
	switch message.Type {
	case types.MessageTypeHeartbeat:
		cp.handleHeartbeat(ctx, message)
	case types.MessageTypeRegister:
		cp.handleAgentRegistration(ctx, message)
	case types.MessageTypeTaskAck:
		cp.handleTaskAck(ctx, message)
	case types.MessageTypeTaskResult:
		cp.handleTaskResult(ctx, message)
	case types.MessageTypeEvent:
		cp.handleAgentEvent(ctx, message)
	}
}

// handleAgentEvent republishes an agent-originated event (a beacon firing) on
// the fleet event stream, scoped to the organisation the agent's token belongs
// to. The token authorises the event, so an agent can only raise events within
// its own org.
func (cp *Controlplane) handleAgentEvent(ctx context.Context, message *types.Message) {

	payload, ok := message.PayloadMap()
	if !ok {
		slog.Warn("dropping event from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(ctx, message.AgentId, payload)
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

// handleAgentRegistration records an agent that has (re)connected and re-issues
// its desired state. The dispatch is fast: a reconnect with unchanged state is
// a no-op the agent can skip, and the drift check catches anything that changed
// while it was gone.
func (cp *Controlplane) handleAgentRegistration(ctx context.Context, message *types.Message) {

	payload, ok := message.PayloadMap()
	if !ok {
		slog.Warn("dropping register message from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(ctx, message.AgentId, payload)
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

	// "agent registered" used to be logged whether or not the agent was stored,
	// so the one line an operator greps for when a host is missing from the
	// console was also the line printed when the host failed to land in it.
	if err := cp.storage.CreateAgent(ctx, agent); err != nil {
		slog.Error("could not store a registering agent",
			slog.String("agent_id", agent.Id), slog.String("error", err.Error()))
		return
	}
	slog.Info("agent registered", slog.String("agent_id", agent.Id))

	cp.emitEvent("agent", "registered", agent.Id, organisationId, map[string]interface{}{"name": name, "facts": agent.Facts})

	cp.converge(ctx, agent.Id, dispatchFast)
}

// handleHeartbeat refreshes the agent record. It reconverges only when the
// agent is new or its facts or organisation changed, so re-labelling an agent
// re-targets it promptly without dispatching on every 10-second beat. That
// dispatch is fast because it fires either on a facts or org change, where the
// state differs and the agent full-passes anyway, or on the controlplane
// rediscovering a still-running agent after its own restart, where the state is
// identical and the agent skips, avoiding a fleet-wide check storm.
func (cp *Controlplane) handleHeartbeat(ctx context.Context, message *types.Message) {

	payload, ok := message.PayloadMap()
	if !ok {
		slog.Warn("dropping heartbeat from agent: malformed payload", slog.String("agent_id", message.AgentId))
		return
	}

	organisationId, authorized := cp.authorizeAgent(ctx, message.AgentId, payload)
	if !authorized {
		slog.Warn("rejecting heartbeat from agent: invalid token", slog.String("agent_id", message.AgentId))
		return
	}

	name, _ := payload["name"].(string)
	facts := factsFromPayload(payload)

	existing, err := cp.storage.GetAgent(ctx, message.AgentId)

	// A beat that carries only a fingerprint, from an agent that knows to send
	// one, and whose fingerprint matches what is stored: nothing about this host
	// has changed except that it is still here. Write that and only that.
	//
	// This is the steady state - eleven beats in twelve - and it is the whole
	// point of the fingerprint. The row is otherwise rewritten six times a
	// minute per agent, facts jsonb included, after comparing the facts and
	// finding them identical. Status and last_seen are their own statement, so
	// the heartbeat that says "still alive" no longer costs a new version of a
	// row nothing changed.
	//
	// Every condition is required. An older agent sends no fingerprint at all
	// and always sends facts, so it falls through to the full path unchanged -
	// which is what makes a rolling upgrade safe. An unknown agent (err != nil)
	// cannot be created from a fingerprint. And a fingerprint that does *not*
	// match means the two disagree, so the light path would persist that
	// disagreement; the agent resends in full within factsResendInterval, and
	// until it does, liveness is still recorded below.
	if _, sendsFingerprint := payload["facts_sender"]; sendsFingerprint && len(facts) == 0 {
		fingerprint, _ := payload["facts_hash"].(string)

		if err == nil && existing.OrganisationId == organisationId {
			if fingerprint == types.FactsFingerprint(existing.Facts) {
				cameOnline := existing.Status != types.AgentStatusOnline
				if err := cp.storage.UpdateAgentStatus(ctx, message.AgentId, types.AgentStatusOnline); err != nil {
					slog.Error("could not record agent liveness",
						slog.String("agent_id", message.AgentId), slog.String("error", err.Error()))
					return
				}
				if cameOnline {
					cp.emitEvent("agent", "online", message.AgentId, organisationId, nil)
					// The controlplane rediscovering a still-running agent: the
					// same rediscovery the full path dispatches on, and for the
					// same reason - the state is identical, so the agent skips.
					cp.converge(ctx, message.AgentId, dispatchFast)
				}
				return
			}

			// Known agent, fingerprint disagrees, no facts to reconcile with.
			// Record that it is alive and ask for the map rather than converging
			// on a difference we cannot yet see.
			if err := cp.storage.UpdateAgentStatus(ctx, message.AgentId, types.AgentStatusOnline); err != nil {
				slog.Error("could not record agent liveness",
					slog.String("agent_id", message.AgentId), slog.String("error", err.Error()))
			}
			slog.Debug("heartbeat fingerprint differs from stored facts",
				slog.String("agent_id", message.AgentId))
			cp.requestFacts(message.AgentId)
			return
		}

		// Unknown agent, or one whose organisation moved: neither can be settled
		// without the facts themselves. Nothing is written, and the agent is
		// asked for them.
		slog.Debug("heartbeat carries no facts for an agent that needs them",
			slog.String("agent_id", message.AgentId))
		cp.requestFacts(message.AgentId)
		return
	}

	agent := &types.Agent{
		Id:             message.AgentId,
		Name:           name,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          facts,
		OrganisationId: organisationId,
	}

	changed := err != nil || !factsEqual(existing.Facts, facts) || existing.OrganisationId != organisationId
	cameOnline := err != nil || existing.Status != types.AgentStatusOnline

	// A beat that could not be written leaves the host unknown to storage, which
	// is exactly the condition the fingerprint path above answers with
	// requestFacts - so proceeding would emit an "online" event for an agent no
	// page can list, and the next beat would ask for facts that cannot be kept
	// either. Say so once per failed beat and stop.
	if err := cp.storage.CreateAgent(ctx, agent); err != nil {
		slog.Error("could not store a heartbeat",
			slog.String("agent_id", agent.Id), slog.String("error", err.Error()))
		return
	}

	if cameOnline {
		cp.emitEvent("agent", "online", agent.Id, organisationId, nil)
	}

	if joinedOrganisation(existing, err, organisationId) {
		cp.emitEvent("agent", "registered", agent.Id, organisationId, map[string]interface{}{"name": name, "facts": facts})
	}

	if changed {
		cp.converge(ctx, agent.Id, dispatchFast)
	}
}

// requestFacts asks one agent to put its whole fact map on its next beat.
//
// A heartbeat is published, not acknowledged, so an agent that sent its facts
// once has no way to learn that the controlplane did not keep them - and the
// commonest reason it did not is that nobody had signed in yet, so no
// organisation held the enrolment token and the beat was refused. The agent then
// sends only a fingerprint until its resend window elapses, and a host that is
// enrolled, running, and beating is absent from the console for up to two
// minutes. This is the missing half of the fingerprint protocol: the side that
// knows it cannot place the host says so, and the answer arrives in a round trip.
//
// Best effort by design. The request is a plain publish to an agent that may
// have gone away between its beat and this line, and the resend window still
// covers the agent that never hears it, so a failure is logged at debug and the
// beat is not otherwise treated as an error. At most one request per beat per
// unsettled agent, because only a beat provokes one.
func (cp *Controlplane) requestFacts(agentId string) {

	if cp.messageBus == nil {
		return
	}

	err := publishFactsRequest(cp.messageBus, agentId)
	if err != nil {
		slog.Debug("asking an agent for its facts failed",
			slog.String("agent_id", agentId), slog.Any("error", err))
	}
}

// publishFactsRequest is a variable so the ask can be observed in a test without
// a broker: everything else about a heartbeat is visible in storage, and this is
// the one decision whose whole effect leaves the process.
var publishFactsRequest = func(bus *messagebus.MessageBus, agentId string) error {
	return bus.PublishToAgent(agentId, &types.Message{
		Type:      types.MessageTypeFactsRequest,
		AgentId:   agentId,
		Timestamp: time.Now(),
	})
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
func (cp *Controlplane) converge(ctx context.Context, agentId string, mode dispatchMode) {
	cp.convergeForJob(ctx, agentId, mode, "")
}

// convergeForJob is converge with the job the work belongs to, so an automated
// converge's task is discoverable through /jobs rather than only in the agent's
// own history.
func (cp *Controlplane) convergeForJob(ctx context.Context, agentId string, mode dispatchMode, jobId string) {

	agent, err := cp.storage.GetAgent(ctx, agentId)
	if err != nil {
		slog.Error("failed to load agent for converge", slog.String("agent_id", agentId), slog.Any("error", err))
		return
	}

	state := cp.render.DesiredState(ctx, agent)

	cp.dispatchDesiredState(ctx, agentId, state, mode, jobId, cp.render.SourceSha(ctx, agent.OrganisationId))
}

// dispatchDesiredState sends an agent's desired state as a single state run, so
// the agent can order the resources by their requisites and propagate change
// between them (a watch restarting a service). The mode selects how much is sent
// (see dispatchMode). It returns the created task, or nil when there is nothing
// to send or dispatch failed.
// konfig:// sources are resolved up front so the state tracked as the baseline
// carries source_hash, making a changed artifact read as a changed resource in
// the next partial diff; dispatchStateRun resolves again, which is idempotent
// and - now that a resolved file is recognised as resolved - actually a no-op. The baseline is recorded before the
// early return, because a converge whose only change is a removal has nothing
// to send and is exactly the one that must be recorded. A partial dispatch
// sends only what changed since the last dispatch plus its requisite closure,
// falling through to the full state when there is no baseline: a first
// dispatch, or one after a restart.
func (cp *Controlplane) dispatchDesiredState(ctx context.Context, agentId string, state types.DesiredState, mode dispatchMode, jobId, sourceSha string) []*types.Task {

	cp.resolveFileSources(ctx, agentId, &state)

	previous, hadPrevious := cp.dispatched.get(agentId)
	cp.dispatched.set(ctx, agentId, state)

	if hadPrevious {
		cp.updateOrphanLedger(ctx, agentId, previous, state)
	}

	toSend := state
	if mode == dispatchPartial && hadPrevious {
		toSend = targeting.PartialState(previous, state)
	}

	if toSend.IsEmpty() {
		return []*types.Task{}
	}

	task, err := cp.dispatchStateRun(ctx, agentId, jobId, toSend, false, mode == dispatchFast, sourceSha)
	if err != nil {
		slog.Error("failed to dispatch state run to agent", slog.String("agent_id", agentId), slog.Any("error", err))
		return []*types.Task{}
	}

	return []*types.Task{task}
}

// dispatchStateRun sends a state task carrying the whole desired state. When
// test is true the agent reports what would change without writing anything.
// When fast is true the agent may skip the check pass if the state is unchanged
// since its last clean converge. jobId, when non-empty, links the task to a job.
// The commit this state was rendered from rides on the task, so the answer
// recorded when the agent reports success is the commit that converge actually
// proved. Read at result time from the organisation instead, a sync landing in
// between would credit the host with a commit it never applied, and "synced" is
// the one direction this must never be wrong in. It is empty for a dry run and
// for a per-agent apply, neither of which comes from a commit.
func (cp *Controlplane) dispatchStateRun(ctx context.Context, agentId, jobId string, state types.DesiredState, test, fast bool, sourceSha string) (*types.Task, error) {

	cp.resolveFileSources(ctx, agentId, &state)

	payload := map[string]interface{}{
		"state": state,
		"test":  test,
		"fast":  fast,
	}
	if sourceSha != "" {
		payload["source_sha"] = sourceSha
	}

	return cp.dispatchTask(ctx, agentId, jobId, "state", payload)
}

// resolveFileSources inlines the content of any file resource that references
// the org file store (source = "konfig://<name>") before the state goes out
// over NATS. A file whose source cannot be resolved is dropped with a log
// rather than applied with empty content. Sources need auth mode (the store is
// org-scoped); without it, sourced files are dropped.
// A render file is templated with the agent's variables and inlined, so the
// rendered bytes are not the stored artifact and cannot be referenced by the
// store hash. Everything else is referenced by hash, so the agent fetches and
// caches it and an unchanged converge transfers nothing over the wire.
func (cp *Controlplane) resolveFileSources(ctx context.Context, agentId string, state *types.DesiredState) {

	// Already-resolved files do not count as work.
	//
	// This runs twice per dispatch - dispatchDesiredState calls it, then
	// dispatchStateRun calls it again - on the claim that the second pass is a
	// no-op. It was not. The non-render branch records a SourceHash and clears
	// the content but leaves Source set, which is deliberate (the agent reports
	// where a file came from), so the second pass saw the same sourced files, ran
	// GetAgent again and re-read every artifact from the file store. A host with
	// ten sourced files cost three agent reads and twenty file reads where one
	// and ten would do, on every converge of every host, every drift interval.
	//
	// SourceHash is written nowhere else, so it is an exact marker for "this file
	// has been through here".
	unresolved := false
	for _, file := range state.Files {
		if file.Source != "" && file.SourceHash == "" {
			unresolved = true
			break
		}
	}
	if !unresolved {
		return
	}

	agent, agentErr := cp.storage.GetAgent(ctx, agentId)
	organisationId := uuid.Nil
	if agentErr == nil {
		organisationId = agent.OrganisationId
	}

	var vars map[string]any
	resolved := make([]types.File, 0, len(state.Files))
	for _, file := range state.Files {
		// Nothing to source, or sourced and already resolved by the earlier pass.
		if file.Source == "" || file.SourceHash != "" {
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

		artifact, err := queries.GetFileByName(ctx, cp.authDB, organisationId, name)
		if err != nil {
			slog.Error("file source unresolved, dropping", slog.String("file", file.Name), slog.String("source", file.Source), slog.Any("error", err))
			continue
		}

		if file.Render {
			if vars == nil {
				vars = cp.render.Vars(ctx, agent, true)
			}
			rendered, err := render.FileTemplate(artifact.Content, vars)
			if err != nil {
				// Scrubbed, because this error can carry a secret's
				// plaintext. The render three lines up runs with reveal=true,
				// and text/template interpolates the offending value into
				// several of its messages - `range can't iterate over %v`
				// among them - so a files/ artifact containing
				// `{{range .value.db_password}}` wrote the opened secret to
				// this line, once per converge of every matching agent. The
				// Reveal that produced those plaintexts has already primed the
				// redactor for this agent, so Scrub catches them; it was
				// simply never called. orgsecrets' own docstring names this:
				// "splitting them is how a secret ends up in a log".
				slog.Error("rendering file template failed, dropping", slog.String("file", file.Name), slog.String("source", file.Source), slog.String("error", cp.resolver().Scrub(agentId, err.Error())))
				continue
			}
			file.Content = rendered
			file.Source = ""
			file.Render = false
			resolved = append(resolved, file)
			continue
		}

		file.SourceHash = artifact.Hash
		file.Content = ""
		resolved = append(resolved, file)
	}

	state.Files = resolved
}

// handleArtifactRequest resolves an agent's artifact fetch (over NATS
// request/reply): it authenticates the caller by its org agent token and returns
// the artifact's content scoped to that organisation.
func (cp *Controlplane) handleArtifactRequest(ctx context.Context, request *types.ArtifactRequest) *types.ArtifactReply {

	if cp.authDB == nil {
		return &types.ArtifactReply{Error: "file store unavailable"}
	}

	// A per-agent credential first, then the organisation's shared token.
	//
	// The same order decideAgentAuth uses for every other agent message, and it
	// was missing here: this path only ever checked the shared token, so an agent
	// that had enrolled - and therefore presents a credential of its own - was
	// refused its own organisation's files. Every converge sourcing a file from
	// the store failed, on exactly the agents that had done the right thing, and
	// reported it as "unauthorized" against a file the agent was entitled to.
	organisationId, err := queries.OrganisationByAgentCredential(ctx, cp.authDB, request.Token)
	if err != nil {
		slog.Error("resolving an agent credential for an artifact request failed", slog.Any("error", err))
	}

	if organisationId == uuid.Nil {
		organisationId, err = queries.OrganisationByAgentToken(ctx, cp.authDB, request.Token)
		if err != nil {
			slog.Error("resolving an agent token for an artifact request failed", slog.Any("error", err))
		}
	}

	if organisationId == uuid.Nil {
		return &types.ArtifactReply{Error: "unauthorized"}
	}

	artifact, err := queries.GetFileByHash(ctx, cp.authDB, organisationId, request.Hash)
	if err != nil {
		return &types.ArtifactReply{Error: "artifact not found"}
	}

	return &types.ArtifactReply{Content: artifact.Content}
}

// watchRetention prunes task/job/orchestration-run history older than
// retentionDays on an hourly sweep. Enabled only when RETENTION_DAYS > 0.
func (cp *Controlplane) watchRetention(ctx context.Context) {

	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-cp.stop:
			return
		case <-ticker.C:
		}

		cutoff := time.Now().AddDate(0, 0, -cp.config.RetentionDays)
		pruned, err := queries.PruneOldRecords(ctx, cp.authDB, cutoff)
		if err != nil {
			slog.Error("retention sweep failed", slog.Any("error", err))
			continue
		}
		if pruned > 0 {
			slog.Info("retention pruned old records", slog.Int64("count", pruned), slog.Int("days", cp.config.RetentionDays))
		}
	}
}

// handleTaskAck marks a dispatched task as running: the agent picked it up and
// started executing. A result that raced ahead of the ack wins: an ack never
// downgrades a terminal status.
func (cp *Controlplane) handleTaskAck(ctx context.Context, message *types.Message) {

	task, err := cp.storage.GetTask(ctx, message.TaskId)
	if err != nil {
		slog.Warn("dropping ack for unknown task", slog.String("task_id", message.TaskId))
		return
	}

	if task.Status != types.TaskStatusPending {
		return
	}

	task.Status = types.TaskStatusRunning
	if err := cp.storage.UpdateTask(ctx, task); err != nil {
		slog.Error("could not mark a task running",
			slog.String("task_id", task.Id), slog.String("error", err.Error()))
	}
}

// handleTaskResult records what an agent reported back.
//
// The result and the error are independent: a converge that fails partially has
// both, and storing only one used to leave the console a failure with no
// detail. The status comes from whether there was an error and the report is
// kept either way, scrubbed - structured as well as flat, since a resource's
// diff can carry a rendered secret exactly as its prose can.
//
// A `query packages` result is the fleet's package inventory and this is the
// only place it is written, recorded after the task is stored so a failure here
// loses the inventory rather than the task. The commit a host is at is answered
// only by a successful converge and only from the sha the task carried: a
// failed converge proves nothing about a commit, and one carrying no sha (a dry
// run, a per-agent apply) leaves the previous answer alone rather than claiming
// the host is nowhere. Metrics accumulate as results arrive so a /metrics
// scrape never walks the task table, timing dispatch to result - the number an
// operator actually waits on, rather than the agent's own apply time.
func (cp *Controlplane) handleTaskResult(ctx context.Context, message *types.Message) {

	payload, ok := message.PayloadMap()
	if !ok {
		slog.Warn("dropping task result: malformed payload", slog.String("task_id", message.TaskId))
		return
	}

	task, err := cp.storage.GetTask(ctx, message.TaskId)
	if err != nil {
		slog.Warn("task not found", slog.String("task_id", message.TaskId))
		return
	}

	if result, ok := payload["result"].(string); ok && result != "" {
		task.Result = cp.resolver().Scrub(task.AgentId, result)
	}

	errorMessage, hasError := payload["error"].(string)
	if hasError {
		task.Status = types.TaskStatusFailed
		task.Error = cp.resolver().Scrub(task.AgentId, errorMessage)
	} else {
		task.Status = types.TaskStatusCompleted
	}

	if report, ok := payload["report"]; ok && report != nil {
		if encoded, err := json.Marshal(report); err == nil {
			task.Report = json.RawMessage(cp.resolver().Scrub(task.AgentId, string(encoded)))
		} else {
			slog.Warn("dropping unreadable task report", slog.String("task_id", message.TaskId))
		}
	}

	// Nothing downstream may run on a result that was not stored. Storage is what
	// the console reads, what buildJobReport counts and what watchTaskTimeouts
	// judges, so emitting the events and the inventory anyway would announce a
	// converge that no page can show. Logged loudly instead: the task stays
	// unfinished and the timeout sweeper fails it, and this line is the only
	// place that says the fault was here rather than on the host.
	if err := cp.storage.UpdateTask(ctx, task); err != nil {
		slog.Error("dropping task result: could not store it",
			slog.String("task_id", task.Id), slog.String("agent_id", task.AgentId),
			slog.String("error", err.Error()))
		return
	}

	orgId := uuid.Nil
	if agent, err := cp.storage.GetAgent(ctx, task.AgentId); err == nil {
		orgId = agent.OrganisationId
	}
	status := string(task.Status)
	if task.JobId != "" {
		cp.emitEvent("job", "returned", task.AgentId, orgId, map[string]interface{}{
			"job_id": task.JobId, "status": status, "result": taskResultText(*task), "error": task.Error,
		})
	}
	cp.recordInventory(ctx, task, orgId)

	if task.TaskType == "state" {
		cp.emitEvent("state", "result", task.AgentId, orgId, map[string]interface{}{
			"status": status, "result": taskResultText(*task), "error": task.Error,
		})

		if task.Status == types.TaskStatusCompleted {
			if sha, ok := task.Payload["source_sha"].(string); ok && sha != "" {
				if err := cp.storage.RecordConvergedSha(ctx, task.AgentId, sha); err != nil {
					slog.Error("recording the converged commit failed",
						slog.String("agent_id", task.AgentId), slog.Any("error", err))
				}
			}
		}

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

	// Manager-only, and recorded - which it was neither of.
	//
	// This route takes task_type and payload verbatim and hands them to
	// dispatchTask, so `{"task_type":"shell","payload":{"command":"..."}}` is
	// an arbitrary root command on the named host, and `"state"` with a
	// hand-written payload reaches applyState directly, bypassing the
	// parse-and-render path applyConfig goes through. It had only
	// agentInCallerOrg, which checks organisation membership and not role, and
	// it wrote no audit entry at all - so a `member` could run root commands
	// across the organisation and neither the attempt nor the success appeared
	// anywhere. That is the escalation audit.RequireManager's own doc comment
	// says was closed; it was closed on four routes and this fifth one, a
	// thousand lines away, was missed. Three separate audit passes found it
	// independently.
	//
	// The gate goes before the decode, matching /run: whether the caller may
	// ask is not a question about the body. AuditRunFunction rather than a
	// task-type-specific action because the type is not known yet and is not
	// one of the fleet functions ActionFor maps; the type is recorded in the
	// entry's detail below.
	//
	// Gated rather than deleted. The route has no caller in this repository -
	// the CLI and the console only ever GET /agents/{id}/tasks - so removing
	// it would break nothing in tree and is the cleaner end state if no
	// out-of-tree client depends on it. That is the maintainer's call to make;
	// this change closes the hole either way.
	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, agentId) {
		return
	}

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

	task, err := cp.dispatchTask(r.Context(), agentId, "", request.TaskType, request.Payload)
	if err != nil {
		http.Error(w, "failed to dispatch task", http.StatusInternalServerError)
		return
	}

	// The type, never the payload: pkg/types/audit.go states that the detail
	// column deliberately does not carry arguments, and a shell command is the
	// argument this route exists to pass.
	cp.auditor().Request(r, types.AuditRunFunction, agentId, types.AuditSuccess,
		map[string]interface{}{"task_type": request.TaskType, "task_id": task.Id})

	handlers.JSON(w, http.StatusOK, task)
}

// applyConfig pushes an operator-supplied document to one agent.
//
// The template context is the agent's own facts overlaid with any
// operator-supplied vars passed as a JSON object in the ?vars= query parameter,
// value-style, and operator vars win on a name clash. Only the changed
// requisite closure is sent, with no sha: a per-agent apply is configuration
// arriving outside the repository, so it leaves the commit this host is
// credited with where it was rather than claiming a new one. That also makes it
// exactly the kind of out-of-band change an operator later needs to account
// for, so the apply is audited - its shape only, never the document, which can
// carry a rendered secret.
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

	templateVars := cp.render.Vars(r.Context(), agent, true)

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

	err = cp.storage.SetDesiredState(r.Context(), agentId, state)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	tasks := cp.dispatchDesiredState(r.Context(), agentId, state, dispatchPartial, "", "")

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

// deleteAgent deregisters a host and drops what konfig held about it. The
// orphan ledger is derived from the dispatch baseline, so it goes with it: a
// deregistered host holds nothing konfig has an opinion about any more. The
// inventory goes too, since leaving it behind would keep a decommissioned host
// in every advisory answer, and that answer is a list of hosts to act on.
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

	err := cp.storage.DeleteAgent(r.Context(), agentId)
	if err != nil {
		cp.auditor().Request(r, types.AuditAgentDelete, agentId, types.AuditFailure,
			map[string]interface{}{"error": err.Error()})
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	cp.dispatched.forget(r.Context(), agentId)
	if cp.authDB != nil {
		if err := queries.DeleteOrphans(r.Context(), cp.authDB, agentId); err != nil {
			slog.Error("clearing the orphan ledger failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
	if cp.authDB != nil {
		if err := queries.DeleteInventory(r.Context(), cp.authDB, agentId); err != nil {
			slog.Error("forgetting the package inventory for a deregistered agent failed",
				slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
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

	if !cp.resolver().Enabled() {
		http.Error(w, "secrets are not enabled on this controlplane (set KONFIG_MASTER_KEY)", http.StatusNotImplemented)
		return
	}

	public, err := cp.resolver().PublicKey(r.Context(), organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, map[string]string{
		"public_key": base64.StdEncoding.EncodeToString(public),
	})
}

// getAgentState answers with the effective state an agent converges to:
// matched profiles merged with the per-agent override, not just the manually
// applied layer. The merged state and its attribution are derived from the same
// layers, which keeps them in sync, and reveal is false, so the API returns
// sealed ENC[...] markers and never plaintext.
//
// The response carries a resource-id to source map so the UI can show where
// each resource comes from, always as an object and never null, and empty
// resource lists serialise as [] because the client expects arrays. The outcome
// of the last converge is joined in per resource, so the page shows what
// actually applied rather than only what should. Orphans - what this host still
// holds that nothing declares any more - are read here rather than behind a
// route of their own: they belong beside the state they are the negative of,
// and the page asking what a host is supposed to hold is the page that has to
// answer what is left over. Both shas are returned, so the page comparing them
// never has to fetch the git source separately and cannot compare against a
// different organisation's.
func (cp *Controlplane) getAgentState(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	agent, ok := cp.agentInCallerOrg(w, r, agentId)
	if !ok {
		return
	}

	sources := cp.render.Ordered(r.Context(), agent, false)
	state := render.Merge(sources)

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

	provenance := render.Provenance(sources)

	outcomes, convergedAt := cp.latestConvergeOutcomes(r.Context(), agentId, provenance)

	orphans := []types.OrphanedResource{}
	if cp.authDB != nil {
		if recorded, err := queries.ListOrphans(r.Context(), cp.authDB, agentId); err == nil {
			orphans = recorded
		} else {
			slog.Error("reading the orphan ledger failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}

	response := struct {
		types.DesiredState
		Sources      map[string]types.ResourceSource `json:"sources"`
		Outcomes     map[string]string               `json:"outcomes"`
		ConvergedAt  *time.Time                      `json:"converged_at,omitempty"`
		Orphans      []types.OrphanedResource        `json:"orphans"`
		ConvergedSha string                          `json:"converged_sha,omitempty"`
		SourceSha    string                          `json:"source_sha,omitempty"`
	}{
		DesiredState: state, Sources: provenance, Outcomes: outcomes, ConvergedAt: convergedAt,
		Orphans:      orphans,
		ConvergedSha: agent.ConvergedSha,
		SourceSha:    cp.render.SourceSha(r.Context(), agent.OrganisationId),
	}

	handlers.JSON(w, http.StatusOK, response)
}

// latestConvergeOutcomes reads an agent's most recent state task and maps each
// resource id to the outcome of that converge: applied, unchanged, failed, or
// skipped. It returns an empty map (and nil time) when the agent has not
// converged yet. Only ids in known are kept, so the report's summary and beacon
// lines are ignored.
// Same reasoning as the fleet summary: a fast-path converge carries no
// per-resource lines because the agent found the state it received identical to
// the one it last converged clean, so every resource in it is unchanged - a
// great deal more useful to show than the empty state tab this used to render.
func (cp *Controlplane) latestConvergeOutcomes(ctx context.Context, agentId string, known map[string]types.ResourceSource) (map[string]string, *time.Time) {

	tasks, err := cp.storage.RecentStateTasks(ctx, agentId, stateTaskWindow)
	if err != nil {
		return map[string]string{}, nil
	}

	newest, counted, _ := latestConverge(tasks)
	if newest == nil {
		return map[string]string{}, nil
	}
	convergedAt := newest.CreatedAt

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

// latestConverge picks, from a newest-first window of an agent's tasks, the most
// recent converge and the most recent one that actually reported resource lines.
func latestConverge(tasks []*types.Task) (newest *types.Task, counted *types.Task, tally convergeTally) {

	for _, task := range tasks {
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
// The window is read across the deployment in one query, so the tenant filter
// is applied here rather than pushed into the storage layer: without it the
// summary handed back other organisations' agent ids with their converge
// counts. Rows are grouped in arrival order, so each agent's window stays
// newest-first. changed and managed are reported separately rather than as one
// "applied", because on a steady fleet every converge is all-managed and a
// console that only knows the sum has to describe a run that did nothing as
// work. A fast-path converge reports no resource lines, so its counts come from
// the state konfig last dispatched to that agent - the fast path is only taken
// when the agent hashed that exact state and found it already applied, which
// makes every resource in it managed, and without this an idle fleet reported
// "not converged" while converging every ten seconds. The time comes from the
// newest converge of any kind, since that is when the agent last confirmed its
// state, and the counts from the newest one that reported any, since a no-op
// has none to give.
func (cp *Controlplane) agentsConvergeSummary(w http.ResponseWriter, r *http.Request) {

	tasks, err := cp.storage.RecentStateTasks(r.Context(), "", stateTaskWindow)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	visible, enforce, err := cp.visibleAgentIds(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	windows := map[string][]*types.Task{}
	for _, task := range tasks {
		if enforce && !visible[task.AgentId] {
			continue
		}
		windows[task.AgentId] = append(windows[task.AgentId], task)
	}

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

		if counted == nil {
			if dispatched, ok := cp.dispatched.get(agentId); ok {
				tally.managed = len(dispatched.ResourceIds())
			}
		}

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

	state := cp.render.DesiredState(r.Context(), agent)

	task, err := cp.dispatchStateRun(r.Context(), agentId, "", state, true, false, "")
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
		profiles, err := cp.render.Profiles(r.Context(), agent.OrganisationId)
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

	ids, err := queries.ListTeamAgentIds(r.Context(), cp.authDB, teamId, organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// Filtered by organisation, because GetAgent is not scoped.
	//
	// ListTeamAgentIds is org-scoped, but it scopes on the *team* - so a row
	// pairing a foreign agent id with one of this organisation's teams comes
	// back, and GetAgent then loads that agent's whole record, facts included.
	// The insert that could write such a row is fixed in
	// pkg/queries/agent_team.go; this is the second half, so a row already
	// written by the unfixed version cannot still be read back.
	agents := []*types.Agent{}
	for _, id := range ids {
		agent, err := cp.storage.GetAgent(r.Context(), id)
		if err == nil && agent.OrganisationId == organisationId {
			agents = append(agents, agent)
		}
	}

	handlers.JSON(w, http.StatusOK, agents)
}

// convergeProfile reconverges every online agent in the caller's organisation
// that the profile currently matches, so a just-edited profile takes effect
// immediately rather than at the next drift tick.
// It is manager-only, like the other write paths: a profile converge pushes
// configuration to every online agent the profile matches, so it is a
// fleet-wide change and a manager's to make - a member could previously
// converge a whole tier while being refused a file-store upload. The dispatch
// is partial, since a profile converge propagates a config change, and the
// full drift check remains the backstop.
func (cp *Controlplane) convergeProfile(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	profileId, err := uuid.Parse(mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, "invalid profile id", http.StatusBadRequest)
		return
	}

	if !cp.auditor().RequireManager(w, r, types.AuditProfileConverge, profileId.String()) {
		return
	}

	profile, err := queries.GetProfile(r.Context(), cp.authDB, profileId, organisationId)
	if err != nil {
		http.Error(w, "profile not found", http.StatusNotFound)
		return
	}

	// Every agent this profile matches renders from the same organisation
	// configuration, so it is read once rather than once per agent.
	cp.render.BeginSweep(r.Context())
	defer cp.render.EndSweep()

	agents, err := cp.storage.ListAgentsByOrganisation(r.Context(), organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	converged := 0
	for _, agent := range agents {
		if agent.Status != types.AgentStatusOnline {
			continue
		}
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		cp.converge(r.Context(), agent.Id, dispatchPartial)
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

	profile, err := queries.GetProfile(r.Context(), cp.authDB, profileId, organisationId)
	if err != nil {
		http.Error(w, "profile not found", http.StatusNotFound)
		return
	}

	cp.render.BeginSweep(r.Context())
	defer cp.render.EndSweep()

	agents, err := cp.storage.ListAgentsByOrganisation(r.Context(), organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	previews := map[string]string{}
	for _, agent := range agents {
		if agent.Status != types.AgentStatusOnline {
			continue
		}
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		state := cp.render.DesiredState(r.Context(), agent)

		task, err := cp.dispatchStateRun(r.Context(), agent.Id, "", state, true, false, "")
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

	tasks, err := cp.storage.LatestStateTasks(r.Context())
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

// listAgentTasks answers one agent's task history, paged rather than truncated:
// ?page= and ?limit=, with the total in the envelope, so "the newest 500 of
// 9,000" is distinguishable from "all 47".
func (cp *Controlplane) listAgentTasks(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	agentId := vars["id"]

	if _, ok := cp.agentInCallerOrg(w, r, agentId); !ok {
		return
	}

	paging := handlers.ParsePagination(r, storage.MaxTasksByAgent, storage.MaxTasksByAgent)

	tasks, total, err := cp.storage.ListTasksByAgent(r.Context(), agentId, paging.Limit, paging.Offset())
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, handlers.Paged(tasks, total, paging))
}

// dispatchTask stores a new task and publishes it to the agent; the task is
// marked failed immediately when publishing does not succeed. jobId, when
// non-empty, links the task to a fleet job.
// A task is stored pending, meaning dispatched, and the agent's start ack flips
// it to running. A publish that fails produces no converge and therefore no
// converge outcome, so it is counted here: without its own counter the work
// simply never appears anywhere.
func (cp *Controlplane) dispatchTask(ctx context.Context, agentId, jobId, taskType string, payload map[string]interface{}) (*types.Task, error) {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   agentId,
		JobId:     jobId,
		TaskType:  taskType,
		Payload:   payload,
		Status:    types.TaskStatusPending,
		CreatedAt: time.Now(),
	}

	// Returned, not logged and stepped over: a task that is not stored is a task
	// the agent will run and nothing will ever be able to report on. The console
	// polls GET /tasks/{id} and would 404 forever, and a fan-out's job report
	// never reaches Returned >= Targets, so `konfig run` waits out the six-minute
	// stream and blames the agents for not answering.
	if err := cp.storage.CreateTask(ctx, task); err != nil {
		slog.Error("refusing to dispatch a task that could not be stored",
			slog.String("agent_id", agentId), slog.String("task_id", task.Id),
			slog.String("error", err.Error()))
		return nil, fmt.Errorf("storing task: %w", err)
	}

	message := &types.Message{
		Type:      types.MessageTypeTask,
		AgentId:   agentId,
		TaskId:    task.Id,
		Payload:   types.MustPayload(task),
		Timestamp: time.Now(),
	}

	err := cp.messageBus.PublishToAgent(agentId, message)
	cp.metrics.observeDispatch(taskType, err)
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = err.Error()
		if updateErr := cp.storage.UpdateTask(ctx, task); updateErr != nil {
			slog.Error("could not record an undispatchable task as failed",
				slog.String("task_id", task.Id), slog.String("error", updateErr.Error()))
		}
		return nil, err
	}

	return task, nil
}

// getTask answers one task. A task's tenant is its target's: the result and
// payload it carries are that host's rendered state, so it is exactly as
// sensitive as the state route.
func (cp *Controlplane) getTask(w http.ResponseWriter, r *http.Request) {

	vars := mux.Vars(r)
	taskId := vars["id"]

	task, err := cp.storage.GetTask(r.Context(), taskId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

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
// query is the one read-only function - it answers a question and changes
// nothing, which is why it is the only one a `member` can run (see
// requireManager's call site on /run: a query is a read of the fleet, not a
// change to it). For reboot, `required = true` reboots only a host that says it
// needs to, asked of the host at that moment rather than read off the
// `reboot_required` fact, which is on an hour-long cache and so the wrong
// freshness for a decision taken seconds after an upgrade (see
// internal/agent/reboot.go). It is read through boolArg, because the args that
// reach here from a manifest are strings and nothing else can be written there.
//
// What this switch reads is described once, for everybody, in
// events.FunctionArguments: an argument it does not name is dropped in silence,
// which is how a `package` step carrying a `version` reported a rollout that
// upgraded nothing as a success. `konfig validate` refuses those against that
// catalogue, and events.TestFunctionArgumentsMatchResolveFunction reads this
// function's source so the two cannot drift.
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
		kind, _ := args["query"].(string)
		if kind == "" {
			return "", nil, fmt.Errorf("query requires a query argument (disk, memory, load, uptime, interfaces, packages)")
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

	case "reboot":
		required, err := boolArg(args, "required")
		if err != nil {
			return "", nil, fmt.Errorf("reboot: %w", err)
		}
		return "reboot", map[string]interface{}{"required": required}, nil

	default:
		return "", nil, fmt.Errorf("unknown function %q", function)
	}
}

// boolArg reads an argument resolveFunction treats as a boolean, from either
// shape it can arrive in, and refuses anything that is neither.
//
// It has to accept the string forms because a manifest cannot produce anything
// else: `hclStep.Args` and `hclManifestSchedule.Args` are `map[string]string`,
// so `args = { required = "true" }` - which is what konfig's own documented
// monthly-patch orchestration writes - reached a `.(bool)` assertion, failed it,
// and became false. On `reboot`, false does not mean "do nothing": it means
// reboot unconditionally, so the most dangerous documented example in the
// product rebooted every host the selector matched instead of only the hosts
// that said they needed it.
//
// A value that is neither true nor false is an error rather than a fallback, for
// the same reason. Falling back means choosing a default, and on the one
// function that reads a boolean today the default is the destructive branch: a
// step written `required = "yes"` would take the tier down. Failing the step
// leaves the fleet as it was, which is the answer konfig can defend when it does
// not understand the instruction.
func boolArg(args map[string]interface{}, name string) (bool, error) {

	value, present := args[name]
	if !present || value == nil {
		return false, nil
	}

	switch typed := value.(type) {
	case bool:
		return typed, nil
	case string:
		if typed == "" {
			return false, nil
		}
		parsed, err := strconv.ParseBool(typed)
		if err != nil {
			return false, fmt.Errorf("%s must be true or false, got %q", name, typed)
		}
		return parsed, nil
	default:
		return false, fmt.Errorf("%s must be true or false, got a %T", name, value)
	}
}

// prepareJob resolves a selector to matching agents (scoped to the org when auth
// is on), creates a job, records offline agents as failed up front, and returns
// the job, the online agents, a dispatch closure, and the batch size. Both the
// /run handler and the orchestration engine build on it, so a step and a manual
// run fan out through exactly the same path.
// Matching agents are split into online, which are dispatched to, and offline,
// which are reported as unreachable and have their failure recorded up front so
// the job reports it without waiting on an agent that will never answer. The
// target count is fixed here, so completion is judged against every matched
// agent rather than only the tasks dispatched so far, and an explicit id list
// narrows the match rather than replacing it, so --agent and --fact compose:
// naming three hosts and a role targets the intersection, never a wider set
// than either alone.
//
// Agentless hosts from the ssh inventory participate too: the same selector
// matches them, ping and command run over SSH, and package, service, file and
// query run through the applier this controlplane already pushes to converge
// them. What an ssh host cannot serve it sits out rather than failing (see
// sshfleet.Runnable), so "one config tree, two transports" holds for ad-hoc
// execution the way it holds for converge. Both transports carry the resolved
// task type and payload rather than the function and its args, going through
// resolveFunction once, so a default it applies cannot differ by transport.
func (cp *Controlplane) prepareJob(ctx context.Context, organisationId uuid.UUID, selector types.Selector, agentIds []string, function string, args map[string]interface{}, batch string, trigger string) (*types.Job, []*types.Agent, func(*types.Agent) (string, error), int, error) {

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

	agents, err := cp.storage.ListAgents(ctx)
	if err != nil {
		return nil, nil, nil, 0, err
	}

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

	sshHosts := cp.ssh.Matching(ctx, organisationId, selector, function)

	job := &types.Job{
		Id:             uuid.New().String(),
		OrganisationId: organisationId,
		Trigger:        trigger,
		Function:       function,
		Args:           args,
		Targets:        len(online) + len(offlineAgents) + len(sshHosts),
		CreatedAt:      time.Now(),
	}
	if err := cp.storage.CreateJob(ctx, job); err != nil {
		return nil, nil, nil, 0, err
	}
	cp.metrics.observeJob(function, job.Targets)

	// Bounded, for the reason sshDriftWorkers is bounded: each of these holds a
	// TCP connection and a remote process for its whole life, unlike an agent
	// dispatch which is a publish that returns immediately. This used to be one
	// goroutine per matching host with no limit at all, so `konfig run` against a
	// five-hundred-host inventory opened five hundred concurrent ssh dials - the
	// sweep four hundred lines away already decided that was the wrong shape and
	// capped itself at four.
	//
	// Still asynchronous as a whole: the handler answers as soon as the job is
	// recorded, and this drains in the background.
	//
	// Which is why the fan-out below, and the dispatch closure after it, carry
	// the controlplane's context rather than the caller's: both outlive the
	// request that started them, and a job that was accepted has to reach the
	// fleet whether or not whoever asked for it is still on the connection.
	// Shutdown still cancels them.
	hosts := sshHosts
	panics.Go("ssh fan-out for job "+job.Id, func() {
		work := make(chan types.SSHHost)
		var workers sync.WaitGroup
		for i := 0; i < sshDriftWorkers; i++ {
			workers.Add(1)
			go func() {
				defer workers.Done()
				// Guarded per host, not per worker. A Guard outside the loop
				// makes one panicking converge kill this worker for the rest of
				// the job, and with four of them four bad hosts leave the
				// producer blocked on an unbuffered send forever.
				for host := range work {
					func() {
						defer panics.Guard("ssh converge for " + host.Name)
						if converge {
							cp.ssh.Converge(cp.ctx, host, job.Id, organisationId)
						} else {
							cp.ssh.Run(cp.ctx, host, job.Id, organisationId, taskType, payload)
						}
					}()
				}
			}()
		}
		for _, host := range hosts {
			work <- host
		}
		close(work)
		workers.Wait()
	})

	offlineTaskType := "state"
	if !converge {
		offlineTaskType = taskType
	}
	for _, agent := range offlineAgents {
		cp.recordOfflineTask(ctx, agent.Id, job.Id, offlineTaskType)
		cp.emitEvent("job", "returned", agent.Id, agent.OrganisationId, map[string]interface{}{
			"job_id": job.Id, "status": string(types.TaskStatusFailed), "error": "agent offline",
		})
	}

	dispatch := func(agent *types.Agent) (string, error) {
		if converge {
			task, err := cp.dispatchStateRun(cp.ctx, agent.Id, job.Id, cp.render.DesiredState(cp.ctx, agent), false, false, cp.render.SourceSha(cp.ctx, agent.OrganisationId))
			if err != nil {
				return "", err
			}
			return task.Id, nil
		}
		task, err := cp.dispatchTask(cp.ctx, agent.Id, job.Id, taskType, payload)
		if err != nil {
			return "", err
		}
		return task.Id, nil
	}

	return job, online, dispatch, batchSize, nil
}

// run fans a function out over NATS to every online agent whose facts match the
// selector, recording the dispatch as a job so results can be aggregated. When
// authentication is on the fan-out is scoped to the caller's organisation.
// The caller is authorised before the body is read, so a member's fleet-wide
// command is rejected without konfig parsing what they asked for, and the
// rejection is audited too: an attempt to run something against the fleet is
// the interesting event, not only a successful one. Agents narrows the fan-out
// to named ids on top of the selector, which matches facts, so "these three
// hosts" was previously inexpressible without a fact that happened to single
// them out.
//
// The audit record is written before dispatch, so a fan-out that kills the
// controlplane mid-wave still leaves a record that it was asked for; the
// arguments are deliberately not stored, since a command line can carry a
// secret and the log is readable by anyone who can read the organisation. A
// batched run rolls out wave by wave in the background, so the request returns
// the job immediately.
func (cp *Controlplane) run(w http.ResponseWriter, r *http.Request) {

	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, "fleet") {
		return
	}

	var request struct {
		Selector types.Selector         `json:"selector"`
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

	job, online, dispatch, batchSize, err := cp.prepareJob(r.Context(), organisationId, request.Selector, request.Agents, request.Function, request.Args, request.Batch, "")
	if err != nil {
		cp.auditor().Request(r, audit.ActionFor(request.Function), audit.SelectorSummary(request.Selector),
			types.AuditFailure, map[string]interface{}{"function": request.Function, "error": err.Error()})
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	dispatched := make([]string, 0, len(online))
	for _, agent := range online {
		dispatched = append(dispatched, agent.Id)
	}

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
		panics.Go("batched rollout for job "+job.Id, func() { cp.runBatched(cp.ctx, job.Id, online, batchSize, dispatch, nil) })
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
func (cp *Controlplane) recordOfflineTask(ctx context.Context, agentId, jobId, taskType string) {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   agentId,
		JobId:     jobId,
		TaskType:  taskType,
		Status:    types.TaskStatusFailed,
		Error:     "agent offline",
		CreatedAt: time.Now(),
	}
	// The whole purpose of this row is that the job report counts the
	// unreachable host instead of omitting it, so a write that fails here is the
	// exact failure the function exists to prevent: the job waits out its stream
	// on an agent nobody is expecting an answer from.
	if err := cp.storage.CreateTask(ctx, task); err != nil {
		slog.Error("could not record an offline agent's task",
			slog.String("agent_id", agentId), slog.String("job_id", jobId),
			slog.String("error", err.Error()))
	}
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
// gate is what an orchestration step's health gate looks like from here: given a
// wave and the moment its work finished, report whether it may proceed. Nil for
// `/run` and for a schedule, which pace a fan-out but make no promise about the
// service behind it.
type gate func(wave []*types.Agent, since time.Time) error

// runBatched dispatches a fan-out in rolling waves, waiting for each to return
// before starting the next.
//
// The cancellation entry is cleared on a deferred call so the early return on
// cancellation clears it too; otherwise a cancelled id stays in the map for the
// life of the process, which is a slow leak and, worse, a stale "cancelled" for
// anything reading it later. Cancellation is checked between waves, which is
// where it is useful and the only place it is honest: a wave already dispatched
// is running on those hosts and konfig cannot recall it. Rolling out in batches
// is precisely what an operator does when they expect to be able to stop, and
// waves 2 through 10 of a wrong command used to land regardless.
//
// The health gate sits between a wave returning and the next being dispatched,
// the only place it means anything: a wave that returned is not a wave that is
// healthy, and the point is not to touch the next slice of a service until this
// one is back. `since` is now rather than when the wave started, so a host that
// has answered its task and is about to go down cannot satisfy the gate on the
// heartbeat it sent a moment ago.
func (cp *Controlplane) runBatched(ctx context.Context, jobId string, agents []*types.Agent, size int, dispatch func(*types.Agent) (string, error), passes gate) error {

	defer cp.forgetCancellation(jobId)

	for start := 0; start < len(agents); start += size {

		if cp.jobCancelled(jobId) {
			slog.Info("batch job cancelled between waves",
				slog.String("job_id", jobId), slog.Int("dispatched", start), slog.Int("targets", len(agents)))
			return nil
		}

		end := start + size
		if end > len(agents) {
			end = len(agents)
		}

		wave := agents[start:end]

		// One sweep per wave, rather than one around the whole rollout.
		//
		// The agents in a wave are dispatched back to back and render from the
		// same organisation configuration, so reading it once is the same win the
		// drift sweep gets. Scoping it to the wave rather than the job is what
		// keeps that safe: a batched rollout can run for many minutes, and a
		// cache held across all of it would serve later waves - and any drift
		// converge overlapping them - configuration read before the rollout
		// started. Between waves the cache is dropped, so a git sync landing
		// mid-rollout reaches the waves that have not gone out yet.
		taskIds := []string{}
		func() {
			cp.render.BeginSweep(ctx)
			defer cp.render.EndSweep()

			for _, agent := range wave {
				id, err := dispatch(agent)
				if err != nil {
					slog.Error("batch job dispatch to agent failed", slog.String("job_id", jobId), slog.String("agent_id", agent.Id), slog.Any("error", err))
					continue
				}
				taskIds = append(taskIds, id)
			}
		}()

		cp.waitForTasks(ctx, taskIds, batchWaveTimeout)

		if passes == nil {
			continue
		}
		if err := passes(wave, time.Now()); err != nil {
			slog.Error("a wave did not come back; stopping the rollout",
				slog.String("job_id", jobId), slog.Int("dispatched", end), slog.Int("targets", len(agents)), slog.Any("error", err))
			return err
		}
	}

	return nil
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
// It targets by id rather than by the original selector: the fleet may have
// changed since, and a rerun that picked up hosts the first run never touched
// would not be a rerun.
func (cp *Controlplane) rerunJob(w http.ResponseWriter, r *http.Request) {

	jobId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, jobId) {
		return
	}

	job, err := cp.storage.GetJob(r.Context(), jobId)
	if err != nil {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}
	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	tasks, err := cp.storage.ListTasksByJob(r.Context(), jobId)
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

	rerun, online, dispatch, batchSize, err := cp.prepareJob(r.Context(),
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
		panics.Go("batched rerun for job "+rerun.Id, func() { cp.runBatched(cp.ctx, rerun.Id, online, batchSize, dispatch, nil) })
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
// It is named plainly, because konfig cannot recall work already on a host.
func (cp *Controlplane) cancelJobHandler(w http.ResponseWriter, r *http.Request) {

	jobId := mux.Vars(r)["id"]

	if !cp.auditor().RequireManager(w, r, types.AuditRunFunction, jobId) {
		return
	}

	job, err := cp.storage.GetJob(r.Context(), jobId)
	if err != nil {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}
	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	cp.cancelJob(jobId)

	report, err := cp.buildJobReport(r.Context(), job)
	dispatched := 0
	if err == nil {
		dispatched = len(report.Agents)
	}

	cp.auditor().Request(r, types.AuditRunFunction, jobId, types.AuditSuccess,
		map[string]interface{}{"cancelled": true, "already_dispatched": dispatched})

	handlers.JSON(w, http.StatusOK, map[string]interface{}{
		"job_id":             jobId,
		"status":             "cancelling",
		"already_dispatched": dispatched,
		"note":               "waves not yet dispatched are cancelled; agents already sent this job will still run it",
	})
}

// waitForTasks blocks until every named task has returned (reached a terminal
// state) or the timeout elapses. The task-timeout sweep is the ultimate backstop
// against a task that never returns, so a wave always eventually proceeds.
func (cp *Controlplane) waitForTasks(ctx context.Context, taskIds []string, timeout time.Duration) {

	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(batchPollInterval)
	defer ticker.Stop()

	for range ticker.C {
		if time.Now().After(deadline) {
			return
		}

		// One query for the whole wave. This used to read every task in the
		// wave individually, every tick: a 25% batch over a thousand agents is
		// 250 tasks polled five hundred times before the two-minute wave
		// timeout, which is sixty thousand single-row reads to answer "is
		// anything still running".
		open, err := cp.storage.CountOpenTasks(ctx, taskIds)
		if err != nil {
			slog.Error("counting a wave's open tasks failed", slog.Any("error", err))
			continue
		}
		if open == 0 {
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
func (cp *Controlplane) buildJobReport(ctx context.Context, job *types.Job) (jobReport, error) {

	tasks, err := cp.storage.ListTasksByJob(ctx, job.Id)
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

// getJob answers one job. A job missing from the caller's organisation is a 404
// rather than a 403, as with agents: a job id is a uuid, and confirming one
// exists in another tenant is the only thing a 403 would add.
func (cp *Controlplane) getJob(w http.ResponseWriter, r *http.Request) {

	job, err := cp.storage.GetJob(r.Context(), mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	if !cp.jobInCallerOrg(r, job) {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	report, err := cp.buildJobReport(r.Context(), job)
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

	job, err := cp.storage.GetJob(r.Context(), mux.Vars(r)["id"])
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
		report, err := cp.buildJobReport(r.Context(), job)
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

// streamEvents tails an organisation's fleet events over SSE.
//
// The subscription is made before any response is written, so a subscription
// failure returns a clean error status rather than a half-open event stream,
// and a buffered channel bridges the NATS callback goroutine to this request
// goroutine, the only one that writes the response. A slow client drops events
// past the buffer, since a tail need not be lossless; switch to a per-client
// JetStream consumer if replay is ever needed.
//
// ?history=N replays the last N stored events, oldest first, before the live
// tail, so the events page opens with context - live-only clients such as the
// CLI omit it, and it is a no-op without JetStream. A tiny window between the
// history and the live subscription may drop or repeat an event, which a tail
// tolerates. Nothing sets a named SSE event: the category and name live in the
// payload, so the default "message" event reaches both a browser EventSource
// and the CLI, which reads data: lines.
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
			data, _ := json.Marshal(event)
			fmt.Fprintf(w, "data: %s\n\n", data)
			flusher.Flush()
		case <-keepalive.C:
			fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}

// listJobs answers a page of fleet jobs.
//
// Scoping and filtering happen in the query: filtering a page after reading it
// returns short pages and a total that describes something the caller cannot
// see. Outcomes come from one aggregate for the whole page, where the list used
// to build a report per job with its own task query - a fleet on a five-minute
// schedule makes 288 jobs a day, so a month of history was 8,601 round trips
// for one page. The per-agent rows stay the detail endpoint's job: a list
// carrying every agent's result would be the N+1 in another shape.
func (cp *Controlplane) listJobs(w http.ResponseWriter, r *http.Request) {

	paging := handlers.ParsePagination(r, storage.MaxJobs, storage.MaxJobs)

	// The enforce flag is honoured rather than discarded, because jobFilter
	// fails *open* on the zero uuid: its predicate is
	// `($1::uuid IS NULL OR organisation_id = $1)` and nullableUUID maps
	// uuid.Nil to SQL NULL, so a nil organisation removes the filter and the
	// page - plus its total - covers the whole deployment. Each row carries
	// Function and Args, and for `function == "command"` Args is the command
	// line, which this file notes elsewhere can carry a secret.
	//
	// Every other listing and by-id route refuses uuid.Nil explicitly
	// (scoping.go's visibleAgents and jobInCallerOrg both say so in as many
	// words); this was the one that forgot, and it forgot in the direction
	// that answers rather than refuses. A nil-organisation session is also
	// reachable: an unlocked count in AcceptInvitation plus migration 0024's
	// ON DELETE SET NULL can leave a user with a NULL organisation whose next
	// login mints a token carrying the zero uuid.
	organisationId, enforce := cp.scoped(r)
	if enforce && organisationId == uuid.Nil {
		handlers.JSON(w, http.StatusOK, handlers.Paged([]jobReport{}, 0, paging))
		return
	}

	jobs, total, err := cp.storage.ListJobs(r.Context(), storage.ListJobsParams{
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

	ids := make([]string, 0, len(jobs))
	for _, job := range jobs {
		ids = append(ids, job.Id)
	}
	summaries, err := cp.storage.JobSummaries(r.Context(), ids)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	reports := make([]jobReport, 0, len(jobs))
	for _, job := range jobs {
		summary := summaries[job.Id]
		reports = append(reports, jobReport{
			Job:      job,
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
// A database is required. There used to be a fallback to an in-memory store and
// it only half worked: agents, tasks and jobs lived in memory while profiles,
// values, teams, audit and everything else went through pkg/queries against a
// database that was not there, so authentication was off, the git source could
// not sync, and nothing could be rendered - the mode could not converge a host,
// which is the one thing konfig is for. Failing here says that in one line
// instead of at the first converge, and authentication is unconditional for the
// same reason: it read as a choice but the alternative was that mode.
//
// Every choice the deployment makes is read in one place, having previously
// been seven assignments poked into the controlplane after construction, which
// made their required order - all of them before EnableAuthentication, which
// builds the subsystems that read them - something you could only learn by
// getting it wrong. DRIFT_INTERVAL (seconds) tunes the drift-check cadence and
// 0 disables it.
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

	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		slog.Error("DATABASE_URL is required (postgres); see compose.yaml for a local one")
		return 1
	}

	store, err := storage.NewPostgres(databaseURL)
	if err != nil {
		slog.Error("failed to connect to postgres", slog.Any("error", err))
		return 1
	}
	defer store.Close()

	messageBus, err := messagebus.NewNamedMessageBus(natsURL, "konfig-controlplane")
	if err != nil {
		slog.Error("failed to connect to NATS", slog.Any("error", err))
		return 1
	}
	defer messageBus.Close()

	masterKey, err := secrets.ParseMasterKey(os.Getenv("KONFIG_MASTER_KEY"))
	if err != nil {
		slog.Error("invalid KONFIG_MASTER_KEY", slog.Any("error", err))
		return 1
	}
	if masterKey == nil {
		slog.Info("secrets disabled (set KONFIG_MASTER_KEY to enable sealed values)")
	}

	// Through variables.* rather than a bare strconv.Atoi with the error
	// discarded, which is what these three used to be.
	//
	// A typo was silence: RETENTION_DAYS=90d parsed as an error, the error was
	// dropped, and retention stayed off forever with nothing said. DRIFT_INTERVAL=5m
	// was worse for being plausible - it reverted to the default, which happens to
	// be five minutes, so it looked like it had worked. And CONVERGE_ON_SYNC was
	// `!= "false"`, so `False`, `0`, `no` and `off` all meant *true*, which is the
	// opposite of what anybody writing them intended.
	//
	// The minimums are part of the contract: a negative drift interval silently
	// disables drift checking and a negative retention silently disables pruning,
	// and "surprising" is exactly what a typo should not be able to reach.
	deployment := Config{
		AgentToken:     os.Getenv("AGENT_TOKEN"),
		ConvergeOnSync: variables.Truthy("CONVERGE_ON_SYNC", true),
		DriftInterval:  driftInterval(),
		RetentionDays:  variables.Int("RETENTION_DAYS", 0, 0),
		SSH: sshexec.Config{
			PrivateKeyPath: os.Getenv("KONFIG_SSH_KEY"),
			KnownHostsPath: os.Getenv("KONFIG_SSH_KNOWN_HOSTS"),
		},
		ApplierBinaryPath: os.Getenv("KONFIG_APPLIER_BINARY"),
		MasterKey:         masterKey,
	}

	controlplane := NewControlplane(store, messageBus)
	controlplane.Configure(deployment)

	config := loadAuthConfig()
	if err := checkAuthConfig(config); err != nil {
		slog.Error("refusing to start with this authentication configuration", slog.Any("error", err))
		return 1
	}
	controlplane.EnableAuthentication(store.DB(), config)

	// Start returns nil when it stopped on a signal, which is a successful exit:
	// returning 1 there would make every orderly restart look like a crash to
	// systemd, docker and anything reading exit codes.
	if err := controlplane.Start(port); err != nil {
		slog.Error("controlplane stopped", slog.Any("error", err))
		return 1
	}

	slog.Info("controlplane stopped")
	return 0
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

	// A minimum of one hour: a negative or zero expiry is accepted by the signer
	// and issues sessions that are already expired, so every sign-in appears to
	// succeed and every subsequent request 401s.
	tokenExpiry := variables.Int("JWT_TOKEN_EXPIRY", 72, 1)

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

	// Zero means "leave it to the UI connect flow", which is a real choice - so a
	// mistyped id silently looked like a deliberate one.
	gitSourceInstallationId := variables.Int64("GIT_SOURCE_INSTALLATION_ID", 0, 0)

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

// minimumDriftInterval is the shortest sweep cadence konfig will run.
//
// The reader's minimum cannot carry this, because 0 is the disable sentinel
// rather than a bound - so `DRIFT_INTERVAL=1` was accepted in silence and
// dispatched to the entire fleet every second, forever. Thirty seconds is the
// liveness window: a cadence shorter than that converges hosts faster than the
// controlplane can observe them to be online.
const minimumDriftInterval = 30 * time.Second

// driftInterval reads the sweep cadence, refusing a value that would make the
// sweep a load generator. The floor is applied loudly, because silently running
// at a different cadence than the operator asked for is its own surprise.
func driftInterval() time.Duration {

	interval := variables.Seconds("DRIFT_INTERVAL", driftCheckInterval, 0)

	if interval > 0 && interval < minimumDriftInterval {
		slog.Warn("DRIFT_INTERVAL is below the floor, so the floor is used",
			slog.Duration("configured", interval),
			slog.Duration("using", minimumDriftInterval),
			slog.String("note", "0 disables the drift sweep entirely"))
		return minimumDriftInterval
	}

	return interval
}
