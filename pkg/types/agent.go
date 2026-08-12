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
}
