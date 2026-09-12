package types

import (
	"time"

	"github.com/google/uuid"
)

// Job aggregates one fleet fan-out: a function dispatched to every agent a
// selector matched. Per-agent results are the tasks carrying this job's id, so
// the job itself stores only what the fan-out was.
//
// OrganisationId is what the job routes filter on: without it a fan-out is
// attributable to no tenant, so /jobs could only ever return everything or
// nothing. Jobs recorded before the column existed carry uuid.Nil and are
// treated as belonging to no organisation.
//
// Trigger names what caused this fan-out when it was not a person ("reactor
// restart_nginx", "schedule nightly_converge") and is empty for an operator's
// own run. Without it an automated fleet action was absent from /jobs entirely:
// a reactor that converged forty hosts left forty loose task rows and no record
// that one decision caused them.
type Job struct {
	Id string `json:"id"`
	// Zero for a job that belongs to no organisation. See types.Agent for why
	// this carries no `omitempty`.
	OrganisationId uuid.UUID              `json:"organisation_id"`
	Trigger        string                 `json:"trigger,omitempty"`
	Function       string                 `json:"function"`
	Args           map[string]interface{} `json:"args,omitempty"`
	Targets        int                    `json:"targets"`
	CreatedAt      time.Time              `json:"created_at"`
}
