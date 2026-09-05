package types

import "time"

// Event is a controlplane-published fact about the fleet: an agent lifecycle
// change, a job return, a state-run result, or a beacon firing. Events are
// published on the NATS subject events.<org>.<category>.<name> (org is "none"
// when authentication is off), which is what `konfig events` tails and what
// reactors match against.
type Event struct {
	Id        string                 `json:"id"`
	OrgId     string                 `json:"org_id,omitempty"`
	Category  string                 `json:"category"`
	Name      string                 `json:"name"`
	AgentId   string                 `json:"agent_id,omitempty"`
	Data      map[string]interface{} `json:"data,omitempty"`
	Timestamp time.Time              `json:"timestamp"`
}
