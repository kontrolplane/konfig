package messagebus

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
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
	// js is set only when the server has JetStream, in which case events are
	// persisted to a stream for replay; otherwise events are live-only.
	js nats.JetStreamContext
}

// eventStreamName is the JetStream stream that captures every fleet event for
// replay (the events page history).
const eventStreamName = "EVENTS"

func NewMessageBus(url string) (*MessageBus, error) {
	conn, err := nats.Connect(url)
	if err != nil {
		return nil, err
	}
	mb := &MessageBus{conn: conn}
	mb.initEventStream()
	return mb, nil
}

// initEventStream sets up the events stream so history can be replayed. When the
// server has no JetStream (the benchmark and test servers do not), events fall
// back to live-only pub/sub, which is the previous behaviour.
// ponytail: memory storage, so history is per server lifetime; switch to file
// storage with a volume if history must survive a NATS restart.
func (mb *MessageBus) initEventStream() {
	js, err := mb.conn.JetStream()
	if err != nil {
		slog.Error("jetstream unavailable, events are live-only", slog.Any("error", err))
		return
	}
	_, err = js.AddStream(&nats.StreamConfig{
		Name:      eventStreamName,
		Subjects:  []string{eventSubjectRoot + ".>"},
		Retention: nats.LimitsPolicy,
		Storage:   nats.MemoryStorage,
		MaxMsgs:   10000,
		MaxAge:    24 * time.Hour,
	})
	if err != nil && !errors.Is(err, nats.ErrStreamNameAlreadyInUse) {
		slog.Error("jetstream unavailable, events are live-only", slog.Any("error", err))
		return
	}
	mb.js = js
}

func (mb *MessageBus) PublishToAgent(agentId string, message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	subject := fmt.Sprintf("agent.%s", agentId)
	return mb.conn.Publish(subject, data)
}

func (mb *MessageBus) PublishToControlplane(message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return mb.conn.Publish("controlplane", data)
}

func (mb *MessageBus) SubscribeAgent(agentId string, handler func(*types.Message)) error {
	subject := fmt.Sprintf("agent.%s", agentId)
	_, err := mb.conn.Subscribe(subject, func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			slog.Error("unmarshaling message failed", slog.Any("error", err))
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
			slog.Error("unmarshaling message failed", slog.Any("error", err))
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
			slog.Error("marshaling artifact reply failed", slog.Any("error", err))
			return
		}
		if err := msg.Respond(data); err != nil {
			slog.Error("responding to artifact request failed", slog.Any("error", err))
		}
	})
	return err
}

// eventSubjectRoot is the root of the events.<org>.<category>.<name> subject
// hierarchy every fleet event is published on.
const eventSubjectRoot = "events"

// eventOrgToken maps an org id to its subject token, using "none" for the empty
// (auth-disabled) org so the subject always has a well-formed org segment.
func eventOrgToken(orgId string) string {
	if orgId == "" {
		return "none"
	}
	return orgId
}

// eventSubject is the NATS subject an event is published on:
// events.<org>.<category>.<name>, with "none" for the empty (auth-off) org.
func eventSubject(event *types.Event) string {
	return fmt.Sprintf("%s.%s.%s.%s", eventSubjectRoot, eventOrgToken(event.OrgId), event.Category, event.Name)
}

// PublishEvent publishes a fleet event on events.<org>.<category>.<name>. When
// JetStream is available the publish persists to the events stream (for replay)
// and still reaches live subscribers; otherwise it is a plain publish.
func (mb *MessageBus) PublishEvent(event *types.Event) error {
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	if mb.js != nil {
		_, err := mb.js.Publish(eventSubject(event), data)
		return err
	}
	return mb.conn.Publish(eventSubject(event), data)
}

// ReplayEvents returns up to limit of the most recent stored events matching the
// subject pattern, oldest first, so a new subscriber can load history before
// tailing live. It returns nothing when JetStream is unavailable or limit <= 0.
func (mb *MessageBus) ReplayEvents(pattern string, limit int) ([]*types.Event, error) {
	if mb.js == nil || limit <= 0 {
		return nil, nil
	}

	sub, err := mb.js.PullSubscribe(pattern, "", nats.DeliverAll())
	if err != nil {
		return nil, err
	}
	defer sub.Unsubscribe()

	events := []*types.Event{}
	for {
		msgs, err := sub.Fetch(256, nats.MaxWait(500*time.Millisecond))
		if err != nil {
			break // a timeout means the history is drained
		}
		for _, msg := range msgs {
			var event types.Event
			if err := json.Unmarshal(msg.Data, &event); err == nil {
				events = append(events, &event)
			}
			msg.Ack()
		}
		if len(msgs) < 256 {
			break
		}
	}

	if len(events) > limit {
		events = events[len(events)-limit:]
	}
	return events, nil
}

// SubscribeEvents delivers every event matching the subject pattern (e.g.
// "events.>" for the whole fleet or "events.<org>.>" for one org) to the
// handler, and returns a function that ends the subscription.
func (mb *MessageBus) SubscribeEvents(pattern string, handler func(*types.Event)) (func(), error) {
	sub, err := mb.conn.Subscribe(pattern, func(msg *nats.Msg) {
		var event types.Event
		if err := json.Unmarshal(msg.Data, &event); err != nil {
			slog.Error("unmarshaling event failed", slog.Any("error", err))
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
