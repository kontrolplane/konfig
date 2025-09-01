package types

import (
	"time"
)

type AgentStatus string

const (
	AgentStatusOnline      AgentStatus = "online"
	AgentStatusOffline     AgentStatus = "offline"
	AgentStatusUnreachable AgentStatus = "unreachable"
)

type Agent struct {
	ID        string            `json:"id" db:"id"`
	Name      string            `json:"name" db:"name"`
	IPAddress string            `json:"ip_address" db:"ip_address"`
	Status    AgentStatus       `json:"status" db:"status"`
	LastSeen  time.Time         `json:"last_seen" db:"last_seen"`
	Metadata  map[string]string `json:"metadata" db:"metadata"`
	CreatedAt time.Time         `json:"created_at" db:"created_at"`
	UpdatedAt time.Time         `json:"updated_at" db:"updated_at"`
}
