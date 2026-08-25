package types

import (
	"time"

	"github.com/google/uuid"
)

// Step is one stage of an orchestration: a function fanned out to the agents a
// selector matches, optionally in rolling batches, and optionally gated behind
// earlier steps. It reuses the same execution vocabulary as `konfig run`.
type Step struct {
	Name              string                 `json:"name"`
	Selector          Selector               `json:"selector"`
	Function          string                 `json:"function"` // ping|command|package|service|file|converge|reboot
	Args              map[string]interface{} `json:"args,omitempty"`
	Batch             string                 `json:"batch,omitempty"`   // e.g. "25%" or "5"
	Require           []string               `json:"require,omitempty"` // step names that must succeed first
	ContinueOnFailure bool                   `json:"continue_on_failure,omitempty"`
	// Wait is the health gate: after each wave, the engine waits for the hosts it
	// just touched to be healthy again before taking the next one.
	Wait *Wait `json:"wait,omitempty"`
}

// Wait is a step's health gate.
//
// It is the piece that makes coordinated patching possible, and the piece a
// per-host patch tool structurally cannot have. `batch = "25%"` already stops a
// fleet from taking an action all at once, but a batch that returns is not a
// batch that is *healthy*: a wave of hosts that took a reboot has answered its
// task and then gone away, and dispatching the next wave on the strength of that
// answer is how every replica of a service ends up down in the same minute. The
// gate holds the run until the wave is back and converging, so the availability
// promise is about the service rather than about the dispatch.
//
// A timeout is a failure of the step, not a shrug: hosts that never came back are
// exactly what an operator has to know about before the run continues.
type Wait struct {
	// For is what counts as healthy:
	//
	//   online     - the agent is connected again and has been heard from since
	//                the wave ran. A host that never went down passes at once.
	//   converged  - online, and its most recent converge since the wave finished
	//                completed without a failed resource. This is "green", and it
	//                is what a patched host has to reach before the next batch of
	//                its peers is touched.
	For string `json:"for"`
	// Timeout bounds the wait, as a duration ("15m"). Empty takes the engine's
	// default; a wave that does not come back inside it fails the step.
	Timeout string `json:"timeout,omitempty"`
}

// What a gate can wait for. Two, and deliberately only two: a longer list of
// health notions would each need a definition of "green" that konfig can
// actually observe, and konfig observes exactly these.
const (
	WaitForOnline    = "online"
	WaitForConverged = "converged"
)

// Gate reports whether the step has a health gate, and what it waits for.
func (s Step) Gate() (Wait, bool) {
	if s.Wait == nil || s.Wait.For == "" {
		return Wait{}, false
	}
	return *s.Wait, true
}

// Orchestration is an org-scoped, ordered document of steps: a multi-agent
// workflow ("migrate the db, then rolling-restart the web tier").
type Orchestration struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Name           string    `json:"name"`
	Steps          []Step    `json:"steps"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// StepStatus is the outcome of one step within a run.
type StepStatus string

const (
	StepStatusPending   StepStatus = "pending"
	StepStatusRunning   StepStatus = "running"
	StepStatusSucceeded StepStatus = "succeeded"
	StepStatusFailed    StepStatus = "failed"
	StepStatusSkipped   StepStatus = "skipped"
)

// StepResult is one step's progress within an orchestration run: the job it
// dispatched and how many of its targets returned.
type StepResult struct {
	Name     string     `json:"name"`
	JobId    string     `json:"job_id,omitempty"`
	Status   StepStatus `json:"status"`
	Returned int        `json:"returned"`
	Total    int        `json:"total"`
}

// OrchestrationRunStatus is the state of a whole run.
type OrchestrationRunStatus string

const (
	OrchestrationRunRunning   OrchestrationRunStatus = "running"
	OrchestrationRunSucceeded OrchestrationRunStatus = "succeeded"
	OrchestrationRunFailed    OrchestrationRunStatus = "failed"
)

// OrchestrationRun records one execution of an orchestration: the per-step
// results as they progress, and the overall status.
type OrchestrationRun struct {
	Id              uuid.UUID              `json:"id"`
	OrganisationId  uuid.UUID              `json:"-"`
	OrchestrationId uuid.UUID              `json:"orchestration_id"`
	Name            string                 `json:"name"`
	Status          OrchestrationRunStatus `json:"status"`
	Steps           []StepResult           `json:"steps"`
	CreatedAt       time.Time              `json:"created_at"`
	UpdatedAt       time.Time              `json:"updated_at"`
}
