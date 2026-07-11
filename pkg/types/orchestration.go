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
	Function          string                 `json:"function"` // ping|command|package|service|file|converge
	Args              map[string]interface{} `json:"args,omitempty"`
	Batch             string                 `json:"batch,omitempty"`   // e.g. "25%" or "5"
	Require           []string               `json:"require,omitempty"` // step names that must succeed first
	ContinueOnFailure bool                   `json:"continue_on_failure,omitempty"`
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
	JobID    string     `json:"job_id,omitempty"`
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
