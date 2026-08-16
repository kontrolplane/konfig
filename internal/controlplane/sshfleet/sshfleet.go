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
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"strings"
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
	DesiredState(target *types.Agent) types.DesiredState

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
	CreateTask(task *types.Task) error
	UpdateTask(task *types.Task) error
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
}

// New returns a Runner. A zero sshexec.Config means agentless hosts are not
// dispatched to, which is the default.
func New(db *sql.DB, fleet Fleet, tasks TaskStore, config sshexec.Config, applierBinary string) *Runner {
	return &Runner{db: db, fleet: fleet, tasks: tasks, config: config, applierBinary: applierBinary}
}

// Runnable reports whether a function can run over SSH. ping and command are
// pure remote execution; converge copies the applier binary to the host and runs
// it there. The declarative single-resource functions still route through a
// converge, so they are not listed here.
func Runnable(function string) bool {
	return function == "ping" || function == "command" || function == "converge"
}

// Matching returns the org's ssh inventory hosts whose facts match the selector,
// but only when the function is SSH-runnable and SSH is configured. Otherwise it
// returns nothing, so ssh hosts silently sit out functions they cannot serve
// rather than reporting spurious failures.
func (r *Runner) Matching(organisationId uuid.UUID, selector types.Selector, function string) []types.SSHHost {

	if r.db == nil || organisationId == uuid.Nil || !Runnable(function) || !r.config.Enabled() {
		return nil
	}

	// Converge needs the applier binary to copy to the host; without it, ssh
	// hosts sit out a converge rather than failing it.
	if function == "converge" && r.applierBinary == "" {
		return nil
	}

	hosts, err := queries.ListSSHHosts(r.db, organisationId)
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
func (r *Runner) Run(host types.SSHHost, jobId string, organisationId uuid.UUID, function string, args map[string]interface{}) {

	command := "true" // ping: a no-op that succeeds when the connection does.
	taskType := "ping"
	if function == "command" {
		command, _ = args["command"].(string)
		taskType = "shell"
	}

	task := r.startTask(host, jobId, taskType)

	output, err := sshexec.Run(r.config, host, command)
	task.Result = strings.TrimRight(output, "\n")
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = err.Error()
	} else {
		task.Status = types.TaskStatusCompleted
	}

	r.finishTask(task, jobId, organisationId)
}

// Converge converges one inventory host by copying the applier binary and the
// host's rendered desired state over SSH and running the applier there. The
// outcome records as a "state" task under the job (agent id "ssh:<name>"), so an
// agentless converge aggregates identically to an agent's.
func (r *Runner) Converge(host types.SSHHost, jobId string, organisationId uuid.UUID) {

	task := r.startTask(host, jobId, "state")

	result, err := r.converge(host, organisationId)
	task.Result = r.fleet.Scrub(task.AgentId, strings.TrimRight(result, "\n"))
	if err != nil {
		task.Status = types.TaskStatusFailed
		task.Error = r.fleet.Scrub(task.AgentId, err.Error())
	} else {
		task.Status = types.TaskStatusCompleted
	}

	r.finishTask(task, jobId, organisationId)
}

// startTask records a run beginning against a host.
func (r *Runner) startTask(host types.SSHHost, jobId, taskType string) *types.Task {

	task := &types.Task{
		Id:        uuid.New().String(),
		AgentId:   "ssh:" + host.Name,
		JobId:     jobId,
		TaskType:  taskType,
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	r.tasks.CreateTask(task)

	return task
}

// finishTask stores the outcome and puts it on the event stream.
func (r *Runner) finishTask(task *types.Task, jobId string, organisationId uuid.UUID) {

	r.tasks.UpdateTask(task)
	r.fleet.EmitEvent("job", "returned", task.AgentId, organisationId, map[string]interface{}{
		"job_id": jobId, "status": string(task.Status), "error": task.Error,
	})
}

// converge dials the host, gathers its facts to refine targeting, renders its
// desired state, and applies it with the pushed applier over a single
// connection.
func (r *Runner) converge(host types.SSHHost, organisationId uuid.UUID) (string, error) {

	client, err := sshexec.Dial(r.config, host)
	if err != nil {
		return "", err
	}
	defer client.Close()

	if err := r.ensureApplier(client); err != nil {
		return "", err
	}

	// Facts on first connect: the host's reported os/arch/distro refine the
	// operator-declared facts (which carry role/environment), so the same
	// selectors that target agents target this host on what it actually is.
	facts := host.Facts
	if reported, err := client.Run(remoteApplierPath + " facts"); err == nil {
		facts = MergeFacts(host.Facts, reported)
	} else {
		slog.Error("ssh converge gathering facts failed, using declared facts", slog.String("host", host.Name), slog.Any("error", err))
	}

	target := &types.Agent{Id: "ssh:" + host.Name, Name: host.Name, Facts: facts, OrganisationId: organisationId}
	state := r.fleet.DesiredState(target)
	r.InlineFileSources(organisationId, &state)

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
func (r *Runner) ensureApplier(client *sshexec.Client) error {

	binary, err := os.ReadFile(r.applierBinary)
	if err != nil {
		return fmt.Errorf("applier binary unavailable (%s): %w", r.applierBinary, err)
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
func (r *Runner) InlineFileSources(organisationId uuid.UUID, state *types.DesiredState) {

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

		artifact, err := queries.GetFileByName(r.db, organisationId, name)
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
