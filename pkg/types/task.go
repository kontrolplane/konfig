package types

import (
	"encoding/json"
	"time"
)

type TaskStatus string

const (
	TaskStatusPending   TaskStatus = "pending"
	TaskStatusRunning   TaskStatus = "running"
	TaskStatusCompleted TaskStatus = "completed"
	TaskStatusFailed    TaskStatus = "failed"
)

type Task struct {
	Id       string                 `json:"id"`
	AgentId  string                 `json:"agent_id"`
	JobId    string                 `json:"job_id,omitempty"`
	TaskType string                 `json:"task_type"`
	Payload  map[string]interface{} `json:"payload"`
	Status   TaskStatus             `json:"status"`
	Result   string                 `json:"result,omitempty"`
	Error    string                 `json:"error,omitempty"`
	// Report is the structured converge report a state task produces: per-resource
	// verdicts, changes, diffs and durations. Raw rather than a StateReport so a
	// task carrying some other shape later (a structured query's data) needs no
	// new column, and so an unreadable one cannot fail a task's decode.
	//
	// Result stays the flat text derived from it, so a consumer reading prose is
	// not broken by the addition.
	Report    json.RawMessage `json:"report,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
}
