package types

import (
	"time"

	"github.com/google/uuid"
)

// Step is one stage of an orchestration: a Function (ping, command, package,
// service, file, converge or reboot) fanned out to the agents Selector matches,
// optionally in rolling Batch waves ("25%", "5"), and optionally gated behind
// the earlier steps named in Require. It reuses the same execution vocabulary
// as `konfig run`. Wait is the health gate applied after each wave.
type Step struct {
	Name              string                 `json:"name"`
	Selector          Selector               `json:"selector"`
	Function          string                 `json:"function"`
	Args              map[string]interface{} `json:"args,omitempty"`
	Batch             string                 `json:"batch,omitempty"`
	Require           []string               `json:"require,omitempty"`
	ContinueOnFailure bool                   `json:"continue_on_failure,omitempty"`
	Wait              *Wait                  `json:"wait,omitempty"`
}

// Wait is a step's health gate: after each wave the engine holds until the
// hosts it just touched are healthy again.
//
// It is what makes coordinated patching possible and what a per-host patch tool
// structurally cannot have. A batch already stops a fleet acting all at once,
// but a batch that returns is not a batch that is healthy: a wave that took a
// reboot has answered its task and then gone away, and dispatching the next
// wave on the strength of that answer is how every replica ends up down in the
// same minute.
//
// For is "online" (the agent is connected and has been heard from since the
// wave ran, so a host that never went down passes at once) or "converged"
// (online, and its most recent converge since the wave finished had no failed
// resource) - the green a patched host must reach before its peers are touched.
// Timeout bounds the wait as a duration ("15m"), empty taking the engine's
// default; expiry fails the step rather than shrugging, since hosts that never
// came back are exactly what an operator has to know about.
type Wait struct {
	For     string `json:"for"`
	Timeout string `json:"timeout,omitempty"`
}

// What a gate can wait for. Deliberately only two: any further notion of health
// would need a definition of "green" konfig can actually observe.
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
