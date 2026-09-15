package messagebus

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/kontrolplane/konfig/pkg/panics"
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
	// subscriptions is every subscription this bus opened, so Drain can finish
	// the messages already delivered to their callbacks rather than dropping
	// them with the connection.
	subsMu        sync.Mutex
	subscriptions []*nats.Subscription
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
		// Keepalive, which the option set above was missing.
		//
		// Everything here closes the half of the problem where the connection is
		// known to be gone. This closes the other half: a connection that is gone
		// without anybody saying so. A NAT or a stateful firewall drops an idle
		// flow silently, and the library's defaults - a ping every two minutes,
		// two outstanding before it gives up - mean the agent notices about four
		// minutes later. For those four minutes it is "connected", heartbeating
		// into nothing, and green in the console, which is exactly the state the
		// comment above says this option set exists to make impossible.
		//
		// Twenty seconds with three outstanding puts detection at about a minute.
		//
		// That is longer than the controlplane's offline window
		// (types.AgentOfflineAfter, around forty seconds), not shorter - an
		// earlier version of this comment had it the other way round. It is
		// still safe, because the two failures point the same way: the
		// controlplane stops hearing beats immediately and marks the agent
		// offline on its own clock, so a dead flow never reads as green. What
		// the gap costs is the return trip - the agent takes up to a minute to
		// notice and reconnect - so the observable symptom is a host that goes
		// offline promptly and comes back a little later, rather than one that
		// looks alive while publishing into nothing.
		nats.PingInterval(20 * time.Second),
		nats.MaxPingsOutstanding(3),
		// The initial dial. Unset, nats.go waits two seconds per server; naming
		// it means a boot against an unreachable broker fails predictably rather
		// than depending on a default.
		nats.Timeout(5 * time.Second),
		// Drain is how a graceful stop finishes in-flight work. Without a
		// timeout the library uses its own default, and a drain that outlives
		// the supervisor's patience is a SIGKILL, which is what draining exists
		// to avoid.
		nats.DrainTimeout(5 * time.Second),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			slog.Warn("message bus disconnected, reconnecting", slog.Any("error", err))
		}),
		nats.ReconnectHandler(func(conn *nats.Conn) {
			// Redacted, because NATS_URL carries the token as userinfo
			// (nats://<token>@host:4222) and ConnectedUrl does not strip it. This
			// line runs on every broker blip, so the unredacted form put the
			// fleet-wide bus credential into every agent's journald and into
			// whatever ships those logs.
			slog.Info("message bus reconnected", slog.String("url", conn.ConnectedUrlRedacted()))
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
	return mb, nil
}

// EnsureEventStream sets up the events stream so history can be replayed. When
// the server has no JetStream (the benchmark and test servers do not), events
// fall back to live-only pub/sub, which is the previous behaviour.
// note: memory storage, so history is per server lifetime; switch to file
// storage with a volume if history must survive a NATS restart.
//
// Called by the controlplane rather than by every connection. It used to run in
// the constructor, so an agent - which neither publishes to the event stream nor
// reads it - asked the broker to create a stream on every boot. That was
// invisible while the bus had no authorization and every client could do
// anything; with subject permissions it is a publish violation logged on the
// server for each agent in the fleet, which is the broker correctly pointing out
// that an agent was doing something it has no business doing.
// ConnectedURL is the broker this bus is talking to, with any credential in the
// userinfo removed. NATS_URL carries the bus password, so this is the only form
// of it that may be logged - the reconnect handler has always redacted, and a
// caller that wants to announce a successful connection needs the same.
func (mb *MessageBus) ConnectedURL() string {
	if mb.conn == nil {
		return ""
	}
	return mb.conn.ConnectedUrlRedacted()
}

func (mb *MessageBus) EnsureEventStream() {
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

// pendingMessages and pendingBytes bound what one subscription may buffer.
//
// nats.go defaults a subscription to 512k messages or 64MB, whichever comes
// first, and then drops as a slow consumer. On the agent that is a ceiling of
// 64MB of queued work on a process budgeted at ten, reached while a converge
// holds the dispatch goroutine for its fifteen-minute deadline. On the
// controlplane it is the fleet's entire inbound stream. Neither number was
// chosen by anybody; naming smaller ones makes the drop threshold a decision,
// and the slow-consumer handler already reports when it is hit.
const (
	pendingMessages = 4096
	pendingBytes    = 16 * 1024 * 1024
)

// track records a subscription and applies the pending limits.
func (mb *MessageBus) track(subscription *nats.Subscription) {
	if subscription == nil {
		return
	}
	if err := subscription.SetPendingLimits(pendingMessages, pendingBytes); err != nil {
		slog.Warn("could not bound a subscription's pending queue",
			slog.String("subject", subscription.Subject), slog.Any("error", err))
	}

	mb.subsMu.Lock()
	defer mb.subsMu.Unlock()
	mb.subscriptions = append(mb.subscriptions, subscription)
}

// guarded wraps a subscription callback so a panic inside it does not end the
// process.
//
// nats.go does not recover around callbacks, and every handler here runs code
// that parses something the other side sent. On an agent that means a desired
// state which panics one host panics every host it targets: systemd restarts
// them, the controlplane re-issues desired state on register, and the fleet
// enters a five-second crash loop until somebody changes the git config. On the
// controlplane it means one malformed agent message takes down the fleet's
// control loop. The recover belongs here rather than at each call site because
// here it cannot be forgotten by the next subscription.
func guarded(subject string, callback func(*nats.Msg)) func(*nats.Msg) {
	return func(msg *nats.Msg) {
		defer panics.Guard("message bus handler for " + subject)
		callback(msg)
	}
}

// DrainSubscriptions stops inbound delivery and lets the callbacks already
// running finish, while leaving the connection open to publish on.
//
// The distinction from Drain matters at shutdown. A controlplane draining its
// inbound subscriptions still has work to flush outward - the events belonging
// to the very messages it is finishing - and Drain closes the connection, so
// doing that first would leave those events with nowhere to go. The order a
// clean stop needs is: stop listening, finish what arrived, publish what that
// produced, and only then close the connection.
func (mb *MessageBus) DrainSubscriptions(grace time.Duration) {

	mb.subsMu.Lock()
	subscriptions := make([]*nats.Subscription, len(mb.subscriptions))
	copy(subscriptions, mb.subscriptions)
	mb.subsMu.Unlock()

	for _, subscription := range subscriptions {
		if err := subscription.Drain(); err != nil {
			slog.Warn("draining a subscription failed",
				slog.String("subject", subscription.Subject), slog.Any("error", err))
		}
	}

	// Drain is asynchronous: it returns once the drain has started, and the
	// subscription stays valid until the buffered messages have been handed to
	// the callback. Waiting for that is the point - returning early would put us
	// back to closing the queues underneath a callback that is still running.
	deadline := time.Now().Add(grace)
	for _, subscription := range subscriptions {
		for subscription.IsValid() && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
	}
}

// Drain stops accepting new messages and finishes the ones already delivered.
//
// Close drops them. A converge mid-apply and a task result sitting in the write
// buffer are both real work that a deliberate restart should not discard - and
// the agent's own upgrade path is a converge that restarts the agent, so this is
// the common case rather than an edge one.
func (mb *MessageBus) Drain() error {
	mb.closing.Store(true)

	mb.subsMu.Lock()
	subscriptions := make([]*nats.Subscription, len(mb.subscriptions))
	copy(subscriptions, mb.subscriptions)
	mb.subsMu.Unlock()

	for _, subscription := range subscriptions {
		if err := subscription.Drain(); err != nil {
			slog.Warn("draining a subscription failed",
				slog.String("subject", subscription.Subject), slog.Any("error", err))
		}
	}

	// Drains the connection's own buffers, including publishes still queued, and
	// then closes it. Bounded by nats.DrainTimeout.
	return mb.conn.Drain()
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
	subscription, err := mb.conn.Subscribe(subject, guarded(subject, func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			slog.Error("unmarshaling message failed", slog.Any("error", err))
			return
		}
		handler(&message)
	}))
	mb.track(subscription)
	return err
}

// SubscribeControlplane receives every agent's inbound messages.
//
// Queue-subscribed, like the two request/reply responders below and for the same
// reason they give: more than one controlplane is a supported deployment, and a
// plain subscription means every replica receives every heartbeat, ack and
// result and runs the whole handler - the database writes and the job accounting
// included. This was the one subject that had been left out, and it is the
// busiest.
func (mb *MessageBus) SubscribeControlplane(handler func(*types.Message)) error {
	subscription, err := mb.conn.QueueSubscribe("controlplane", "controlplane", guarded("controlplane", func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			slog.Error("unmarshaling message failed", slog.Any("error", err))
			return
		}
		handler(&message)
	}))
	mb.track(subscription)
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
	subscription, err := mb.conn.QueueSubscribe(artifactSubject, "controlplane", guarded(artifactSubject, func(msg *nats.Msg) {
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

		// An artifact too big for the bus is answered, not dropped.
		//
		// Content is []byte and JSON-encodes as base64, so the real ceiling is
		// about three quarters of max_payload - roughly 786KB against the 1MB
		// default, not the 1MB the constant suggests. Over it, Respond fails,
		// the failure was logged only here, and the agent learned nothing until
		// its fifteen-second request timeout elapsed. An operator then saw
		// "nats: timeout" for a file that was simply too large, on a converge
		// that will fail again identically every five minutes.
		if limit := mb.conn.MaxPayload(); limit > 0 && int64(len(data)) > limit {
			oversize, marshalErr := json.Marshal(&types.ArtifactReply{
				Error: fmt.Sprintf("artifact is %d bytes encoded, over this deployment's message bus limit of %d", len(data), limit),
			})
			if marshalErr != nil {
				return
			}
			data = oversize
		}

		if err := msg.Respond(data); err != nil {
			slog.Error("responding to artifact request failed", slog.Any("error", err))
		}
	}))
	mb.track(subscription)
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
	subscription, err := mb.conn.QueueSubscribe(enrolSubject, "controlplane", guarded(enrolSubject, func(msg *nats.Msg) {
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
	}))
	mb.track(subscription)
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

	// Started near the end of the stream rather than at the beginning.
	//
	// DeliverAll fetched and JSON-decoded everything the stream held - up to ten
	// thousand messages - and then threw away all but the last `limit` of them.
	// That ran once per SSE connection, which is once per console tab and once
	// per reconnect, to show the fifty most recent events.
	//
	// The sequence arithmetic is deliberately generous: a stream filtered by
	// subject means the last `limit` *messages* are not necessarily the last
	// `limit` matching ones, so this starts further back than it strictly needs
	// and trims at the end. Wrong only in the direction of reading a few extra,
	// never of showing fewer than exist.
	options := []nats.SubOpt{nats.DeliverAll()}
	if info, err := mb.js.StreamInfo(eventStreamName); err == nil && info != nil {
		if start := int64(info.State.LastSeq) - int64(limit)*replayOverscan; start > int64(info.State.FirstSeq) {
			options = []nats.SubOpt{nats.StartSequence(uint64(start))}
		}
	}

	sub, err := mb.js.PullSubscribe(pattern, "", options...)
	if err != nil {
		return nil, err
	}
	defer sub.Unsubscribe()

	events := []*types.Event{}
	for {
		msgs, err := sub.Fetch(256, nats.MaxWait(500*time.Millisecond))
		if err != nil {
			// A timeout is how a pull subscription says "nothing more", which is
			// the normal end of this loop. Anything else is a real failure, and
			// returning it means the caller can tell a short history from a
			// broken one - a bare break reported both as success.
			if errors.Is(err, nats.ErrTimeout) {
				break
			}
			return events, fmt.Errorf("replaying events: %w", err)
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

// replayOverscan is how many times the requested history to read back through,
// so a subject filter that matches a minority of the stream still finds enough.
const replayOverscan = 4

// SubscribeEventsQueued delivers each matching event to exactly one controlplane
// in the deployment, and returns a function that ends the subscription.
//
// This is what the reactor engine needs and SubscribeEvents is not. A plain
// subscription delivers to every subscriber, which is right for an SSE stream -
// each connected console must see every event - and wrong for a rule that acts
// on one: with two replicas every reactor fired twice, two converges, two job
// rows, two audit entries and two webhook POSTs, and the cooldown could not
// dedupe them because it is a map in one process. The queue group is also the
// honest semantic: a reactor fires once per fleet, not once per replica.
func (mb *MessageBus) SubscribeEventsQueued(pattern string, handler func(*types.Event)) (func(), error) {
	subscription, err := mb.conn.QueueSubscribe(pattern, "controlplane", guarded(pattern, func(msg *nats.Msg) {
		var event types.Event
		if err := json.Unmarshal(msg.Data, &event); err != nil {
			slog.Error("unmarshaling event failed", slog.Any("error", err))
			return
		}
		handler(&event)
	}))
	if err != nil {
		return nil, err
	}
	// Tracked, unlike the per-connection subscription below: this one lives for
	// the life of the process, so a drain has to finish the events already
	// delivered to it rather than dropping them with the connection.
	mb.track(subscription)
	return func() { _ = subscription.Unsubscribe() }, nil
}

// SubscribeEvents delivers every event matching the subject pattern (e.g.
// "events.>" for the whole fleet or "events.<org>.>" for one org) to the
// handler, and returns a function that ends the subscription.
func (mb *MessageBus) SubscribeEvents(pattern string, handler func(*types.Event)) (func(), error) {
	sub, err := mb.conn.Subscribe(pattern, guarded(pattern, func(msg *nats.Msg) {
		var event types.Event
		if err := json.Unmarshal(msg.Data, &event); err != nil {
			slog.Error("unmarshaling event failed", slog.Any("error", err))
			return
		}
		handler(&event)
	}))
	if err != nil {
		return nil, err
	}
	// Not tracked for draining: this one is per SSE connection and the caller
	// unsubscribes when the stream ends, so it is already bounded by something
	// shorter-lived than the process.
	if err := sub.SetPendingLimits(pendingMessages, pendingBytes); err != nil {
		slog.Warn("could not bound an event subscription's pending queue", slog.Any("error", err))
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
