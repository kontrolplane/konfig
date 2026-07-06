package types

import "time"

type MessageType string

const (
	MessageTypeHeartbeat  MessageType = "heartbeat"
	MessageTypeRegister   MessageType = "register"
	MessageTypeTask       MessageType = "task"
	MessageTypeTaskResult MessageType = "task_result"
)

type Message struct {
	Type      MessageType `json:"type"`
	AgentID   string      `json:"agent_id"`
	TaskID    string      `json:"task_id,omitempty"`
	Payload   interface{} `json:"payload"`
	Timestamp time.Time   `json:"timestamp"`
}
