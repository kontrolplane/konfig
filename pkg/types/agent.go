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
	ID       string      `json:"id"`
	Name     string      `json:"name"`
	Status   AgentStatus `json:"status"`
	LastSeen time.Time   `json:"last_seen"`
}
