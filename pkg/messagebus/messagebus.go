package messagebus

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync/atomic"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/nats-io/nats.go"
)

// artifactSubject carries content-addressed file fetches (request/reply). Agents
// request an artifact by hash; the controlplane replies with its bytes.
// note: content rides NATS, so it is bounded by the server's max_payload
// (1 MB default): fine for config artifacts; move to a JetStream Object Store
// if multi-MB blobs ever appear.
const artifactSubject = "artifacts.get"

// enrolSubject carries agent enrolment (request/reply). An agent presents the
// organisation's enrolment token once, with the public key it generated on first
// boot, and is answered with a credential of its own. Request/reply rather than
// the fire-and-forget register path because the agent needs the answer: there is
// nothing to store if the reply never arrives.
const enrolSubject = "agents.enrol"

type MessageBus struct {
	conn *nats.Conn
	// closing distinguishes a shutdown this process asked for from a connection
	// that died on its own. Only the second is fatal; see the ClosedHandler.
	closing atomic.Bool
	// js is set only when the server has JetStream, in which case events are
	// persisted to a stream for replay; otherwise events are live-only.
	js nats.JetStreamContext
}

// eventStreamName is the JetStream stream that captures every fleet event for
// replay (the events page history).
const eventStreamName = "EVENTS"

// Connecting with the library's defaults is what makes a broker restart fatal and
// silent: nats.go gives up after 60 reconnect attempts, and with no handlers the
// connection closes without a word. An agent in that state keeps its process, its
// systemd unit and its heartbeat loop, so it is green everywhere an operator would
// look, and receives nothing forever. Every one of these options exists to make
// the outage either survivable or loud.
// The connection is named, so `nats server report connections` can tell an
// agent from the controlplane instead of listing anonymous clients. Reconnects
// are unlimited rather than the default 60 attempts, because a broker down for
// an hour is an outage to ride out and not a reason to stop being a fleet -
// which is also why the wait carries jitter, or every agent retries on the same
// tick and the broker comes back to a thundering herd. The pending queue is big
// enough to hold a converge's worth of publishes across a short reconnect, so
// results are not dropped for a blip, and the reconnect handler is the line
// that says the fleet is whole again, since subscriptions are re-established by
// the library.
//
// The closed handler is reachable two ways that mean opposite things. An
// unexpected close cannot be recovered from in-process, and a process that
// stays up in that state is the failure this whole set exists to prevent: it
// exits and lets the supervisor restart something that reconnects from scratch.
// A close this process asked for is not that - exiting on it turned every
// deliberate shutdown into a failure, so Close() during a graceful stop exited
// 1 and in tests killed the test binary outright, which is why
// internal/controlplane reported FAIL with no test name attached. Slow
// consumers land in their own handler: the callback is not keeping up and
// messages are being dropped, which otherwise looks like a fleet that went
// quiet.
func connectOptions(name string, closing *atomic.Bool) []nats.Option {
	return []nats.Option{
		nats.Name(name),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(2 * time.Second),
		nats.ReconnectJitter(500*time.Millisecond, 2*time.Second),
		nats.ReconnectBufSize(8 * 1024 * 1024),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			slog.Warn("message bus disconnected, reconnecting", slog.Any("error", err))
		}),
		nats.ReconnectHandler(func(conn *nats.Conn) {
			slog.Info("message bus reconnected", slog.String("url", conn.ConnectedUrl()))
		}),
		nats.ClosedHandler(func(conn *nats.Conn) {
			if closing != nil && closing.Load() {
				slog.Info("message bus connection closed")
				return
			}
			slog.Error("message bus connection closed, exiting so the supervisor can restart", slog.Any("error", conn.LastError()))
			exitClosed()
		}),
		nats.ErrorHandler(func(_ *nats.Conn, subscription *nats.Subscription, err error) {
			subject := ""
			if subscription != nil {
				subject = subscription.Subject
			}
			slog.Error("message bus error", slog.String("subject", subject), slog.Any("error", err))
		}),
	}
}

// exitClosed is what a permanently closed connection does. A variable so a test
// can observe the decision without ending the test binary.
var exitClosed = func() { os.Exit(1) }

func NewMessageBus(url string) (*MessageBus, error) {
	return NewNamedMessageBus(url, "konfig")
}

// NewNamedMessageBus connects with a client name, so the broker's own reporting
// can tell the controlplane and the agents apart.
//
// The bus exists before the connection so its handlers can read the
// shutdown flag: whether a close was asked for is the difference between a
// clean stop and a fatal one.
func NewNamedMessageBus(url, name string) (*MessageBus, error) {
	mb := &MessageBus{}

	conn, err := nats.Connect(url, connectOptions(name, &mb.closing)...)
	if err != nil {
		return nil, err
	}
	mb.conn = conn
	mb.initEventStream()
	return mb, nil
}

// initEventStream sets up the events stream so history can be replayed. When the
// server has no JetStream (the benchmark and test servers do not), events fall
// back to live-only pub/sub, which is the previous behaviour.
// note: memory storage, so history is per server lifetime; switch to file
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

// RequestEnrolment asks the controlplane to enrol this agent, returning the
// credential it should use from then on.
func (mb *MessageBus) RequestEnrolment(request *types.EnrolRequest, timeout time.Duration) (*types.EnrolReply, error) {
	data, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}

	message, err := mb.conn.Request(enrolSubject, data, timeout)
	if err != nil {
		return nil, err
	}

	var reply types.EnrolReply
	if err := json.Unmarshal(message.Data, &reply); err != nil {
		return nil, err
	}
	return &reply, nil
}

// RespondEnrolments serves enrolment requests. A queue group means only one
// controlplane instance answers each, which also makes the "this id is already
// enrolled" check meaningful under more than one replica.
func (mb *MessageBus) RespondEnrolments(handler func(*types.EnrolRequest) *types.EnrolReply) error {
	_, err := mb.conn.QueueSubscribe(enrolSubject, "controlplane", func(msg *nats.Msg) {
		reply := &types.EnrolReply{}

		var request types.EnrolRequest
		if err := json.Unmarshal(msg.Data, &request); err != nil {
			reply.Error = "malformed enrolment request"
		} else {
			reply = handler(&request)
		}

		data, err := json.Marshal(reply)
		if err != nil {
			slog.Error("marshaling enrolment reply failed", slog.Any("error", err))
			return
		}
		if err := msg.Respond(data); err != nil {
			slog.Error("responding to enrolment request failed", slog.Any("error", err))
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
//
// a timeout means the history is drained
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
			break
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

// Stats reports the connection's health for /metrics: whether it is connected
// right now, and how many times it has reconnected since start. A fleet that
// looks quiet because the broker keeps dropping is otherwise indistinguishable
// from a fleet with nothing to say.
func (mb *MessageBus) Stats() (connected bool, reconnects uint64) {
	if mb == nil || mb.conn == nil {
		return false, 0
	}
	return mb.conn.IsConnected(), mb.conn.Stats().Reconnects
}

// Close shuts the connection down deliberately. The flag is set first, so the
// ClosedHandler the connection fires on the way out reads this as the intended
// stop it is rather than as an outage worth exiting over.
func (mb *MessageBus) Close() {
	mb.closing.Store(true)
	if mb.conn != nil {
		mb.conn.Close()
	}
}
