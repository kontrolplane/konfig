package types

import "time"

type Message struct {
	Type      string      `json:"type"`
	AgentID   string      `json:"agent_id"`
	TaskID    string      `json:"task_id,omitempty"`
	Payload   interface{} `json:"payload"`
	Timestamp time.Time   `json:"timestamp"`
}
