package types

import "time"

type MessageType string

const (
	MessageTypeHeartbeat  MessageType = "heartbeat"
	MessageTypeRegister   MessageType = "register"
	MessageTypeTask       MessageType = "task"
	MessageTypeTaskAck    MessageType = "task_ack"
	MessageTypeTaskResult MessageType = "task_result"
	MessageTypeEvent      MessageType = "event"
)

type Message struct {
	Type      MessageType `json:"type"`
	AgentId   string      `json:"agent_id"`
	TaskId    string      `json:"task_id,omitempty"`
	Payload   interface{} `json:"payload"`
	Timestamp time.Time   `json:"timestamp"`
}

// ArtifactRequest asks the controlplane, over NATS request/reply, for a stored
// artifact's content by its sha256 hash. Token is the org agent token, so the
// controlplane scopes the lookup to the requesting agent's organisation.
type ArtifactRequest struct {
	Hash  string `json:"hash"`
	Token string `json:"token"`
}

// ArtifactReply carries the artifact content, or a non-empty Error when the
// lookup fails. Content marshals as base64 in JSON, so binary artifacts survive.
type ArtifactReply struct {
	Content []byte `json:"content,omitempty"`
	Error   string `json:"error,omitempty"`
}
