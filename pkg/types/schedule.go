package types

import (
	"time"

	"github.com/google/uuid"
)

// Schedule kinds.
const (
	ScheduleKindRun           = "run"
	ScheduleKindOrchestration = "orchestration"
)

// ScheduleTarget is what a schedule runs when it fires. For a "run" it is a
// fleet function against a selector (function "converge" re-applies desired
// state, so a scheduled state apply is just a converge run); for an
// "orchestration" it is the orchestration to run.
type ScheduleTarget struct {
	Selector        Selector               `json:"selector,omitempty"`
	Function        string                 `json:"function,omitempty"`
	Args            map[string]interface{} `json:"args,omitempty"`
	Batch           string                 `json:"batch,omitempty"`
	OrchestrationId string                 `json:"orchestration_id,omitempty"`
}

// Schedule fires its target on a cron schedule.
type Schedule struct {
	Id             uuid.UUID      `json:"id"`
	OrganisationId uuid.UUID      `json:"-"`
	Name           string         `json:"name"`
	Cron           string         `json:"cron"`
	Kind           string         `json:"kind"`
	Target         ScheduleTarget `json:"target"`
	LastRunAt      *time.Time     `json:"last_run_at,omitempty"`
	// NextRunAt is computed when the schedule is read, never stored: the next
	// minute the cron matches on the controlplane's own clock, which is the
	// clock the sweep fires on. Sent as an instant because that zone is not on
	// the wire - a browser handed "03:00" cannot know whose 03:00 it is, but it
	// can render an instant in its own. Absent when the expression can never
	// fire (a february 30th) or does not parse.
	NextRunAt *time.Time `json:"next_run_at,omitempty"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}
