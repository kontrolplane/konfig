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
// (1 MB default): fine for config artifacts; move to a JetStream Object Store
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

// eventSubjectRoot is the root of the events.<org>.<category>.<name> subject
// hierarchy every fleet event is published on.
const eventSubjectRoot = "events"

// eventOrgToken maps an org id to its subject token, using "none" for the empty
// (auth-disabled) org so the subject always has a well-formed org segment.
func eventOrgToken(orgID string) string {
	if orgID == "" {
		return "none"
	}
	return orgID
}

// eventSubject is the NATS subject an event is published on:
// events.<org>.<category>.<name>, with "none" for the empty (auth-off) org.
func eventSubject(event *types.Event) string {
	return fmt.Sprintf("%s.%s.%s.%s", eventSubjectRoot, eventOrgToken(event.OrgID), event.Category, event.Name)
}

// PublishEvent publishes a fleet event on events.<org>.<category>.<name>.
func (mb *MessageBus) PublishEvent(event *types.Event) error {
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	return mb.conn.Publish(eventSubject(event), data)
}

// SubscribeEvents delivers every event matching the subject pattern (e.g.
// "events.>" for the whole fleet or "events.<org>.>" for one org) to the
// handler, and returns a function that ends the subscription.
func (mb *MessageBus) SubscribeEvents(pattern string, handler func(*types.Event)) (func(), error) {
	sub, err := mb.conn.Subscribe(pattern, func(msg *nats.Msg) {
		var event types.Event
		if err := json.Unmarshal(msg.Data, &event); err != nil {
			log.Printf("Error unmarshaling event: %v", err)
			return
		}
		handler(&event)
	})
	if err != nil {
		return nil, err
	}
	return func() { sub.Unsubscribe() }, nil
}

func (mb *MessageBus) Close() {
	if mb.conn != nil {
		mb.conn.Close()
	}
}
