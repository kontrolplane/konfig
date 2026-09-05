package types

import (
	"time"

	"github.com/google/uuid"
)

type AgentStatus string

const (
	AgentStatusOnline      AgentStatus = "online"
	AgentStatusOffline     AgentStatus = "offline"
	AgentStatusUnreachable AgentStatus = "unreachable"
)

type Agent struct {
	Id             string            `json:"id"`
	Name           string            `json:"name"`
	Status         AgentStatus       `json:"status"`
	LastSeen       time.Time         `json:"last_seen"`
	Facts          map[string]string `json:"facts,omitempty"`
	OrganisationId uuid.UUID         `json:"organisation_id,omitempty"`
	// ConvergedSha is the commit the configuration behind this agent's last
	// successful converge was rendered from, or empty when that is not known: an
	// agent that has not converged since the column existed, an organisation with
	// no git source, or a host whose last converge came from a per-agent apply
	// rather than the repository. Empty reads as "not known" and never as a
	// mismatch, because an agent that has said nothing must not render as out of
	// sync any more than it should render as in sync.
	ConvergedSha string `json:"converged_sha,omitempty"`
}
