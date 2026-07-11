package messagebus

import (
	"encoding/json"
	"fmt"
	"log"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/nats-io/nats.go"
)

// artifactSubject carries content-addressed file fetches (request/reply). Agents
// request an artifact by hash; the controlplane replies with its bytes.
// ponytail: content rides NATS, so it is bounded by the server's max_payload
// (1 MB default) — fine for config artifacts; move to a JetStream Object Store
// if multi-MB blobs ever appear.
const artifactSubject = "artifacts.get"

type MessageBus struct {
	conn *nats.Conn
}

func NewMessageBus(url string) (*MessageBus, error) {
	conn, err := nats.Connect(url)
	if err != nil {
		return nil, err
	}
	return &MessageBus{conn: conn}, nil
}

func (mb *MessageBus) PublishToAgent(agentID string, message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	subject := fmt.Sprintf("agent.%s", agentID)
	return mb.conn.Publish(subject, data)
}

func (mb *MessageBus) PublishToControlplane(message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return mb.conn.Publish("controlplane", data)
}

func (mb *MessageBus) SubscribeAgent(agentID string, handler func(*types.Message)) error {
	subject := fmt.Sprintf("agent.%s", agentID)
	_, err := mb.conn.Subscribe(subject, func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			log.Printf("Error unmarshaling message: %v", err)
			return
		}
		handler(&message)
	})
	return err
}

func (mb *MessageBus) SubscribeControlplane(handler func(*types.Message)) error {
	_, err := mb.conn.Subscribe("controlplane", func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			log.Printf("Error unmarshaling message: %v", err)
			return
		}
		handler(&message)
	})
	return err
}

// RequestArtifact asks the controlplane for an artifact's content over
// request/reply and returns the decoded reply.
func (mb *MessageBus) RequestArtifact(request *types.ArtifactRequest, timeout time.Duration) (*types.ArtifactReply, error) {
	data, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}

	message, err := mb.conn.Request(artifactSubject, data, timeout)
	if err != nil {
		return nil, err
	}

	var reply types.ArtifactReply
	if err := json.Unmarshal(message.Data, &reply); err != nil {
		return nil, err
	}
	return &reply, nil
}

// RespondArtifacts serves artifact requests: the handler resolves a request into
// a reply, which is sent back to the requester. A queue group means only one
// controlplane instance answers each request.
func (mb *MessageBus) RespondArtifacts(handler func(*types.ArtifactRequest) *types.ArtifactReply) error {
	_, err := mb.conn.QueueSubscribe(artifactSubject, "controlplane", func(msg *nats.Msg) {
		reply := &types.ArtifactReply{}

		var request types.ArtifactRequest
		if err := json.Unmarshal(msg.Data, &request); err != nil {
			reply.Error = "malformed artifact request"
		} else {
			reply = handler(&request)
		}

		data, err := json.Marshal(reply)
		if err != nil {
			log.Printf("Error marshaling artifact reply: %v", err)
			return
		}
		if err := msg.Respond(data); err != nil {
			log.Printf("Error responding to artifact request: %v", err)
		}
	})
	return err
}

func (mb *MessageBus) Close() {
	if mb.conn != nil {
		mb.conn.Close()
	}
}
