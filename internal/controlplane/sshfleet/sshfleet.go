// Package sshfleet reaches the machines that cannot run an agent.
//
// An ssh_host is declared in the same konfig.hcl as everything else and targeted
// by the same selectors, so from a profile's point of view there is no
// difference. The difference is the transport: no NATS connection, no resident
// process, nothing listening. konfig dials the host, pushes the applier binary
// and the host's rendered state, and runs the applier there over one connection.
//
// That transport is the whole reason this is its own package. Everything an
// agent gets for free - a fact report on every heartbeat, a file source fetched
// by hash over NATS, a persistent identity - has to be arranged per connection
// here: facts are gathered by running the applier's `facts` mode before
// rendering, and `konfig://` sources are inlined into the state because there is
// no bus to fetch them over.
//
// What it does not own is what to converge. Rendering a host's desired state is
// the controlplane's, reached through Fleet, so an inventory host and an agent
// are rendered by the same code and cannot drift apart.
package sshfleet

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/sshexec"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Where the applier binary and the pushed state live on an ssh_host. The applier
// needs root to converge system state, so the ssh user is root or equivalent and
// can write here.
const (
	remoteApplierPath = "/opt/konfig/konfig-agent"
	remoteStatePath   = "/opt/konfig/state.json"
)

// Fleet is what converging an inventory host needs from the rest of the
// controlplane: what the host should look like, somewhere to record what
// happened, and the scrubber that keeps a revealed secret out of the record.
//
// DesiredState is the important one. An ssh_host is matched by the same
// selectors and rendered from the same profiles as an agent, so asking the
// controlplane rather than re-deriving it here is what stops the two transports
// from disagreeing about what a host should be running.
type Fleet interface {
	// DesiredState renders what a target should look like. The target is a
	// synthetic agent ("ssh:<name>") carrying the host's merged facts.
	DesiredState(ctx context.Context, target *types.Agent) types.DesiredState

	// EmitEvent publishes a fleet event (job.returned).
	EmitEvent(category, name, agentId string, organisationId uuid.UUID, data map[string]interface{})

	// Scrub removes any secret revealed to this target from text before it is
	// stored.
	Scrub(agentId, text string) string
}

// TaskStore records what a run did, so an agentless result aggregates into a job
// identically to an agent's. Separate from Fleet because the controlplane
// already has a store that satisfies it, and because `CreateTask` there is an
// HTTP handler - two different things with one name is how a call site ends up
// meaning the wrong one.
type TaskStore interface {
	CreateTask(ctx context.Context, task *types.Task) error
	UpdateTask(ctx context.Context, task *types.Task) error
}

// Runner executes functions on inventory hosts.
type Runner struct {
	db    *sql.DB
	fleet Fleet
	tasks TaskStore

	// config is the controlplane's SSH identity. When it is not Enabled,
	// ssh_host inventory is not dispatched to at all.
	config sshexec.Config

	// applierBinary (KONFIG_APPLIER_BINARY) is the agent binary copied to a host
	// to converge it agentlessly. Empty disables ssh converge (ping and command
	// still work); the host must match the binary's OS and architecture.
	applierBinary string

	// The applier's bytes and digest, cached across connections and revalidated
	// on the file's modification time. See applier().
	applierMu    sync.Mutex
	applierBytes []byte
	applierSum   string
	applierStamp time.Time
}

// New returns a Runner. A zero sshexec.Config means agentless hosts are not
// dispatched to, which is the default.
func New(db *sql.DB, fleet Fleet, tasks TaskStore, config sshexec.Config, applierBinary string) *Runner {
	return &Runner{db: db, fleet: fleet, tasks: tasks, config: config, applierBinary: applierBinary}
}

// Where an ad-hoc task is written on an ssh_host while the applier runs it.
const remoteTaskPath = "/opt/konfig/task.json"

// Runnable reports whether a function can run over SSH.
//
// It used to be ping, command and converge, with everything else agent-only -
// which made a part-agentless fleet render as half a fleet: the same selector
// that reached every host for `command` reached only some of them for `package`.
// The gap was never capability. The applier binary this package already pushes to
// converge a host *is* the agent's resource code, so `package`, `service`, `file`
// and `query` are one more file pushed and one more argument, and expressing them
// as shell one-liners over ssh instead would be a second definition of what "the
// package is present" means, diverging from the first on the day a distribution
// changes.
func Runnable(function string) bool {

	switch function {
	case "ping", "command", "converge":
		return true
	default:
		return appliedOverSSH(function)
	}
}

// appliedOverSSH reports whether a function is served by pushing the applier and
// running one task with it, as opposed to ping and command, which need nothing on
// the host at all.
func appliedOverSSH(function string) bool {

	switch function {
	case "package", "service", "file", "query", "reboot":
		return true
	default:
		return false
	}
}

// needsApplier reports whether a function cannot run without the applier binary.
// ping and command deliberately do not, so a controlplane with SSH configured and
// no applier binary still reaches its inventory for pure remote execution.
func needsApplier(function string) bool {
	return function == "converge" || appliedOverSSH(function)
}

// Matching returns the org's ssh inventory hosts whose facts match the selector,
// but only when the function is SSH-runnable and SSH is configured. Otherwise it
// returns nothing, so ssh hosts silently sit out functions they cannot serve
// rather than reporting spurious failures.
// Anything that runs the applier needs the binary to copy to the host; without
// it, ssh hosts sit out those functions rather than failing them.
func (r *Runner) Matching(ctx context.Context, organisationId uuid.UUID, selector types.Selector, function string) []types.SSHHost {

	if r.db == nil || organisationId == uuid.Nil || !Runnable(function) || !r.config.Enabled() {
		return nil
	}

	if needsApplier(function) && r.applierBinary == "" {
		return nil
	}

	hosts, err := queries.ListSSHHosts(ctx, r.db, organisationId)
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

// Run executes an SSH-runnable function on one inventory host and records the
// outcome as a task under the job, so agentless and agent results aggregate
// identically. The task's agent id is "ssh:<name>" so the two transports are
// distinguishable in a job report.
//
// It takes the resolved task type and payload rather than the fleet function and
// its arguments, so both transports go through the controlplane's one mapping
// from a function to what a host actually does. Resolving it again here is how the
// two would come to disagree about a default.
// ping is a no-op that succeeds exactly when the connection does. Output is
// scrubbed, which it was not before: a `command` an operator ran over ssh that
// echoed a secret put the plaintext in the task record, the database and the
// event stream, while the converge path beside it had been scrubbing all along.
// Both transports and every function now get the same treatment.
func (r *Runner) Run(ctx context.Context, host types.SSHHost, jobId string, organisationId uuid.UUID, taskType string, payload map[string]interface{}) {

	task := r.startTask(ctx, host, jobId, taskType)

	var result string
	var report json.RawMessage
	var err error

	switch taskType {
	case "ping":
		result, err = sshexec.Run(r.config, host, "true")
	case "shell":
		command, _ := payload["command"].(string)
		result, err = sshexec.Run(r.config, host, command)
	default:
		result, report, err = r.applyTask(host, taskType, payload)
	}

	task.Result = r.fleet.Scrub(task.AgentId, strings.TrimRight(result, "\n"))
	if len(report) > 0 {
		task.Report = json.RawMessage(r.fleet.Scrub(task.AgentId, string(report)))
	}
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = r.fleet.Scrub(task.AgentId, err.Error())
	} else {
		task.Status = types.TaskStatusCompleted
	}

	r.finishTask(ctx, task, jobId, organisationId)
}

// applyTask runs one ad-hoc task on the host with the pushed applier, which is
// the same switch the connected agent runs against the same resource code.
//
// The task file is removed afterwards. It is not secret today - a package name,
// a service name, a path - but it is the file a future function with an argument
// worth hiding would carry, and a converge's own pushed state is 0600 for exactly
// that reason.
// The applier exits non-zero on a failed task and still prints the outcome, so
// the output is decoded either way and the error inside it is what is reported:
// ssh's "process exited with status 1" says nothing an operator can act on, and
// the applier's own message says everything.
func (r *Runner) applyTask(host types.SSHHost, taskType string, payload map[string]interface{}) (string, json.RawMessage, error) {

	client, err := sshexec.Dial(r.config, host)
	if err != nil {
		return "", nil, err
	}
	defer client.Close()

	if err := r.ensureApplier(client); err != nil {
		return "", nil, err
	}

	envelope, err := json.Marshal(map[string]interface{}{"task_type": taskType, "payload": payload})
	if err != nil {
		return "", nil, err
	}
	if err := client.PushFile(remoteTaskPath, envelope, "0600"); err != nil {
		return "", nil, err
	}
	defer client.Run("rm -f " + remoteTaskPath)

	output, runErr := client.Run(fmt.Sprintf("%s task %s", remoteApplierPath, remoteTaskPath))

	var outcome struct {
		Result string          `json:"result"`
		Error  string          `json:"error"`
		Report json.RawMessage `json:"report"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(output)), &outcome); err != nil {
		if runErr != nil {
			return output, nil, runErr
		}
		return output, nil, fmt.Errorf("the applier returned no readable outcome: %w", err)
	}

	if outcome.Error != "" {
		return outcome.Result, outcome.Report, fmt.Errorf("%s", outcome.Error)
	}
	return outcome.Result, outcome.Report, nil
}

// Converge converges one inventory host by copying the applier binary and the
// host's rendered desired state over SSH and running the applier there. The
// outcome records as a "state" task under the job (agent id "ssh:<name>"), so an
// agentless converge aggregates identically to an agent's.
func (r *Runner) Converge(ctx context.Context, host types.SSHHost, jobId string, organisationId uuid.UUID) {

	task := r.startTask(ctx, host, jobId, "state")

	result, err := r.converge(ctx, host, organisationId)
	task.Result = r.fleet.Scrub(task.AgentId, strings.TrimRight(result, "\n"))
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = r.fleet.Scrub(task.AgentId, err.Error())
	} else {
		task.Status = types.TaskStatusCompleted
	}

	r.finishTask(ctx, task, jobId, organisationId)
}

// startTask records a run beginning against a host.
func (r *Runner) startTask(ctx context.Context, host types.SSHHost, jobId, taskType string) *types.Task {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   "ssh:" + host.Name,
		JobId:     jobId,
		TaskType:  taskType,
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	// A task that could not be stored is a task nobody will ever see finish.
	//
	// The agent path refuses to dispatch one it could not store, for exactly this
	// reason, and this discarded the error instead: the row never exists, the job
	// never reaches Returned >= Targets, and `konfig run` waits out its whole
	// stream on a host that actually ran the command. Logged rather than fatal,
	// because unlike the agent path the work has already started by the time this
	// is called - refusing here would abandon a converge mid-flight.
	if err := r.tasks.CreateTask(ctx, task); err != nil {
		slog.Error("recording the start of an ssh task failed; its job will not see it return",
			slog.String("host", host.Name), slog.String("job_id", jobId),
			slog.String("task_id", task.Id), slog.Any("error", err))
	}

	return task
}

// finishTask stores the outcome and puts it on the event stream.
func (r *Runner) finishTask(ctx context.Context, task *types.Task, jobId string, organisationId uuid.UUID) {

	if err := r.tasks.UpdateTask(ctx, task); err != nil {
		slog.Error("recording the outcome of an ssh task failed; its job will report it as never returned",
			slog.String("agent_id", task.AgentId), slog.String("job_id", jobId),
			slog.String("task_id", task.Id), slog.Any("error", err))
	}

	r.fleet.EmitEvent("job", "returned", task.AgentId, organisationId, map[string]interface{}{
		"job_id": jobId, "status": string(task.Status), "error": task.Error,
	})
}

// converge dials the host, gathers its facts to refine targeting, renders its
// desired state, and applies it with the pushed applier over a single
// connection.
// Facts are gathered on first connect: the host's reported os, arch and distro
// refine the operator-declared facts, which carry role and environment, so the
// same selectors that target agents target this host on what it actually is.
func (r *Runner) converge(ctx context.Context, host types.SSHHost, organisationId uuid.UUID) (string, error) {

	client, err := sshexec.Dial(r.config, host)
	if err != nil {
		return "", err
	}
	defer client.Close()

	if err := r.ensureApplier(client); err != nil {
		return "", err
	}

	facts := host.Facts
	if reported, err := client.Run(remoteApplierPath + " facts"); err == nil {
		facts = MergeFacts(host.Facts, reported)
	} else {
		slog.Error("ssh converge gathering facts failed, using declared facts", slog.String("host", host.Name), slog.Any("error", err))
	}

	target := &types.Agent{Id: "ssh:" + host.Name, Name: host.Name, Facts: facts, OrganisationId: organisationId}
	state := r.fleet.DesiredState(ctx, target)
	r.InlineFileSources(ctx, organisationId, &state)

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
// applier returns the applier binary and its digest, read once rather than per
// connection.
//
// This ran before the "does the host already have it?" check, on every converge
// and every applied task: a 500-host inventory on the default five-minute drift
// interval read and SHA-256'd about 7.5 MB five hundred times every five minutes
// - close to four gigabytes hashed - to conclude five hundred times that the
// binary was already up to date.
//
// Revalidated on modification time, because the whole point of the digest is
// that a new applier reaches the fleet: an upgrade replaces the file under a
// running controlplane, and a cache that ignored that would pin the fleet to the
// binary that happened to be on disk at boot.
func (r *Runner) applier() ([]byte, string, error) {

	info, err := os.Stat(r.applierBinary)
	if err != nil {
		return nil, "", fmt.Errorf("applier binary unavailable (%s): %w", r.applierBinary, err)
	}

	r.applierMu.Lock()
	defer r.applierMu.Unlock()

	if r.applierBytes != nil && r.applierStamp.Equal(info.ModTime()) {
		return r.applierBytes, r.applierSum, nil
	}

	binary, err := os.ReadFile(r.applierBinary)
	if err != nil {
		return nil, "", fmt.Errorf("applier binary unavailable (%s): %w", r.applierBinary, err)
	}
	digest := sha256.Sum256(binary)

	r.applierBytes = binary
	r.applierSum = hex.EncodeToString(digest[:])
	r.applierStamp = info.ModTime()

	return r.applierBytes, r.applierSum, nil
}

func (r *Runner) ensureApplier(client *sshexec.Client) error {

	binary, sum, err := r.applier()
	if err != nil {
		return err
	}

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

// MergeFacts overlays the host's reported facts (JSON from the applier's facts
// mode) onto the operator-declared facts, so built-in facts the host reports win
// while declared role/environment facts remain.
func MergeFacts(declared map[string]string, reportedJSON string) map[string]string {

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

// InlineFileSources replaces each konfig:// file source with the artifact's
// actual content, since an ssh_host has no NATS connection to fetch it by hash.
// A source that cannot be resolved drops the file (logged) rather than applying
// empty content.
func (r *Runner) InlineFileSources(ctx context.Context, organisationId uuid.UUID, state *types.DesiredState) {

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

		artifact, err := queries.GetFileByName(ctx, r.db, organisationId, name)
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
