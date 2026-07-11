package types

import "time"

// Job aggregates one fleet fan-out: a function dispatched to every agent a
// selector matched. Per-agent results are the tasks carrying this job's id, so
// the job itself stores only what the fan-out was.
type Job struct {
	ID        string                 `json:"id"`
	Function  string                 `json:"function"`
	Args      map[string]interface{} `json:"args,omitempty"`
	Targets   int                    `json:"targets"`
	CreatedAt time.Time              `json:"created_at"`
}
