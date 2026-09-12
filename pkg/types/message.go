package types

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"time"
)

type MessageType string

const (
	MessageTypeHeartbeat  MessageType = "heartbeat"
	MessageTypeRegister   MessageType = "register"
	MessageTypeTask       MessageType = "task"
	MessageTypeTaskAck    MessageType = "task_ack"
	MessageTypeTaskResult MessageType = "task_result"
	MessageTypeEvent      MessageType = "event"
	// MessageTypeFactsRequest is the controlplane asking one agent to put its
	// whole fact map on its next beat, because it holds nothing it can reconcile
	// a bare fingerprint against: the agent is unknown to it, or its
	// organisation moved under it, or the fingerprint disagrees with what is
	// stored. Without it the agent waits out its resend window - two minutes -
	// before the controlplane can see the host at all, which is exactly the gap
	// a first sign-in claiming the enrolment token falls into.
	MessageTypeFactsRequest MessageType = "facts_request"
)

type Message struct {
	Type    MessageType `json:"type"`
	AgentId string      `json:"agent_id"`
	TaskId  string      `json:"task_id,omitempty"`
	// Payload is the message's body, left as the bytes it arrived in.
	//
	// It used to be an interface{}, which meant decoding a message built the
	// payload as a tree of maps and slices whether or not anybody wanted one -
	// and the agent's converge did want one, so it marshalled that tree straight
	// back to bytes to hash it and then unmarshalled those bytes into a typed
	// DesiredState. Three full representations of the same state, on the process
	// with the smallest memory budget in the system, for a path documented as "a
	// hash compare, no filesystem work".
	//
	// Raw bytes let a reader decode once into whatever shape it actually needs,
	// and let the agent hash what arrived rather than a re-serialisation of it.
	// types.Task.Report is json.RawMessage for the same reason.
	Payload   json.RawMessage `json:"payload"`
	Timestamp time.Time       `json:"timestamp"`
}

// NewPayload encodes a message body.
//
// Constructing a Message means encoding its payload now rather than letting
// json.Marshal do it later, which is the cost of the field being raw. An error
// here means a value that cannot be represented as JSON at all - a channel, a
// function, a cyclic structure - which is a programming mistake rather than a
// runtime condition, so callers that build a payload from a literal use
// MustPayload and the ones assembling caller-supplied data check it.
func NewPayload(body any) (json.RawMessage, error) {
	if body == nil {
		return nil, nil
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	return encoded, nil
}

// MustPayload is NewPayload for bodies built from literals in this codebase,
// where a marshalling failure is a bug rather than bad input.
//
// It does not panic - a malformed message is a better outcome than a dead
// controlplane or a dead agent - but it is loud, and that is not decoration. A
// map[string]interface{} accepts any value, so `"token": a.token` and
// `"token": a.token()` both compile when token is a func() string, and only the
// second is what anybody meant. The first marshals to an error, and an earlier
// version of this returned that error as the payload and said nothing: every
// heartbeat in the fleet went out with no token in it, every one was rejected as
// unauthenticated, and the whole fleet went offline with nothing in any log
// explaining why. The log line below is the thing that would have made that a
// two-minute diagnosis.
func MustPayload(body any) json.RawMessage {
	encoded, err := NewPayload(body)
	if err != nil {
		slog.Error("a message payload could not be encoded; sending an error in its place",
			slog.String("type", fmt.Sprintf("%T", body)),
			slog.Any("error", err))
		return json.RawMessage(`{"error":"payload could not be encoded"}`)
	}
	return encoded
}

// DecodePayload decodes a message body into target.
//
// A missing payload decodes as a no-op rather than an error: several message
// types legitimately carry none, and a task ack is the common one.
func (m *Message) DecodePayload(target any) error {
	if len(m.Payload) == 0 {
		return nil
	}
	return json.Unmarshal(m.Payload, target)
}

// PayloadMap decodes a message body as a map, which is what the handlers that
// read a few named fields out of it want.
func (m *Message) PayloadMap() (map[string]interface{}, bool) {
	if len(m.Payload) == 0 {
		return nil, false
	}
	var decoded map[string]interface{}
	if err := json.Unmarshal(m.Payload, &decoded); err != nil {
		return nil, false
	}
	return decoded, true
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
