package types

import (
	"time"

	"github.com/google/uuid"
)

// Reactor action kinds.
const (
	ReactorActionConverge = "converge"
	ReactorActionRun      = "run"
	ReactorActionWebhook  = "webhook"
)

// Reactor is an org-scoped rule that fires an action when a fleet event matches
// its pattern. An empty Category or Event matches any value for that field, so a
// reactor can target one specific event (e.g. beacon.service_down) or a whole
// category. The action runs against the agent the event names.
type Reactor struct {
	Id             uuid.UUID              `json:"id"`
	OrganisationId uuid.UUID              `json:"-"`
	Name           string                 `json:"name"`
	Category       string                 `json:"category"`
	Event          string                 `json:"event"`
	Action         string                 `json:"action"`
	Function       string                 `json:"function,omitempty"`
	Args           map[string]interface{} `json:"args,omitempty"`
	WebhookURL     string                 `json:"webhook_url,omitempty"`
	CreatedAt      time.Time              `json:"created_at"`
	UpdatedAt      time.Time              `json:"updated_at"`
}
