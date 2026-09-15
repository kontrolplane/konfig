// A worked example of consuming konfig's event stream.
//
// konfig deliberately has no returner registry. salt has one because its event
// bus was not something you could point a consumer at; konfig's is - every fleet
// fact is published on NATS as `events.<org>.<category>.<name>`, and JetStream
// captures it - so "write a returner plugin, in-tree, in Go, and redeploy the
// agent" is replaced by "subscribe". This is that story, made concrete: it is
// what you would fork to ship results into Elasticsearch, page on a failed
// converge, or write an audit trail somewhere konfig will never know about.
//
//	source .env   # NATS_CONTROLPLANE_PASSWORD, written by `make env`
//	go run ./examples/event-consumer -nats nats://localhost:4222
//	go run ./examples/event-consumer -org <org-uuid>                  # one tenant
//	go run ./examples/event-consumer -subject 'events.*.state.result' # converges only
//	go run ./examples/event-consumer -durable my-sink                 # resume where it stopped
//
// See README.md in this directory for the credential the stack expects, and for
// what a real consumer should do differently.
//
// Two things worth understanding before this is load-bearing anywhere.
//
// The stream is bounded and in memory (10,000 messages, 24 hours - see
// pkg/messagebus). A durable consumer resumes where it stopped, but a consumer
// that was down longer than the stream's retention has missed events, and a
// controlplane restart empties it. That is the right trade for a notification
// stream and the wrong one for a ledger: if what you are building must not miss
// anything, the audit log in postgres is the durable record, and this is how you
// find out quickly.
//
// And events are dropped rather than queued when the publisher is behind, on
// purpose - backpressure on a notification stream must never become backpressure
// on the fleet's ingest. A consumer that cannot keep up loses events and the
// controlplane logs that it dropped them. So does this, in the error handler:
// a consumer silently losing events looks exactly like a quiet fleet.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/kontrolplane/konfig/pkg/types"
)

// drainTimeout bounds the wait for in-flight events to finish on shutdown. It
// is a little under what a supervisor usually allows before SIGKILL, because a
// drain that outlives the supervisor's patience is not a graceful stop.
const drainTimeout = 10 * time.Second

// main subscribes to the fleet's event stream and hands each event to handle.
//
// The subject grammar is the filter. `events.>` is everything; narrowing it is
// how a consumer subscribes to one organisation, one category, or one event
// without decoding and discarding the rest:
//
//	events.>                        every event, every organisation
//	events.<org-uuid>.>             one organisation (-org)
//	events.none.>                   the organisation events carry when auth is off
//	events.*.beacon.>               every beacon firing
//	events.*.state.result           every converge result
//	events.*.inventory.collected    a host's package inventory landing
//	events.*.config.sync_failed     the one an on-call channel wants
//
// Prefer -org over filtering in the handler. A multi-tenant deployment publishes
// every organisation onto the same subject tree, so `events.>` is a subscription
// to other people's fleets: decoding them to throw them away is both work the
// broker could have skipped and a consumer that cannot be given a credential
// narrower than "all of it".
//
// A durable consumer survives this process restarting, because JetStream
// remembers how far it got; without one the subscription is live-only and
// anything emitted while it was down is gone. It starts at DeliverAll rather
// than DeliverNew, since a durable consumer starting at "new" silently skips
// everything already in the stream on its first run, which reads as "nothing is
// happening" rather than as a cold start.
//
// The connection is named, so `nats server report connections` says which
// consumer this is rather than listing an anonymous client, and reconnects are
// unlimited with jitter, matching what the agent and the controlplane do: a
// broker restart must not silently end the subscription and leave a process
// that looks healthy and receives nothing forever.
//
// The EVENTS stream belongs to the controlplane, which creates it at startup. A
// consumer must not create it, or a typo in -subject would bring a second
// stream into being with different retention and quietly capture nothing - so
// the interesting failure is that there is no stream, which nats phrases as
// something a reader cannot act on.
func main() {

	url := flag.String("nats", envOr("NATS_URL", nats.DefaultURL), "nats server url; may carry credentials as nats://user:password@host:4222 (NATS_URL)")
	user := flag.String("user", envOr("NATS_USER", "controlplane"), "nats user (NATS_USER); only the controlplane user may read the event stream")
	password := flag.String("password", envOr("NATS_PASSWORD", os.Getenv("NATS_CONTROLPLANE_PASSWORD")), "nats password (NATS_PASSWORD, NATS_CONTROLPLANE_PASSWORD)")
	org := flag.String("org", "", "organisation id to scope the subscription to; \"none\" is the one events carry when authentication is off")
	subject := flag.String("subject", "", "subject to subscribe to; overrides -org (default events.<org>.>, or events.> with no -org)")
	durable := flag.String("durable", "", "jetstream durable name; empty subscribes live-only")
	flag.Parse()

	// The bus moved from one shared token to a user per role, so a token is not
	// a credential this broker has any way to accept - it is refused at connect
	// with "Authorization Violation", which says nothing about why. Said here
	// instead, once, because an .env from before the change still has the
	// variable in it (see `make env`).
	if os.Getenv("NATS_TOKEN") != "" && *password == "" {
		log.Println("NATS_TOKEN is set but no longer works: the bus authenticates a controlplane user and " +
			"an agent user with passwords. run `make env` and use NATS_CONTROLPLANE_PASSWORD (packaging/nats/nats.conf)")
	}

	pattern := subjectFor(*org, *subject)

	options := []nats.Option{
		nats.Name("konfig-event-consumer"),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(time.Second),
		nats.ReconnectJitter(time.Second, 5*time.Second),
		nats.Timeout(5 * time.Second),
		nats.DrainTimeout(drainTimeout),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			log.Printf("disconnected: %v", err)
		}),
		nats.ReconnectHandler(func(c *nats.Conn) {
			// Redacted: NATS_URL may carry the password as userinfo, and this
			// line runs on every broker blip.
			log.Printf("reconnected to %s", c.ConnectedUrlRedacted())
		}),
		nats.ErrorHandler(reportAsyncError),
	}
	if *password != "" {
		options = append(options, nats.UserInfo(*user, *password))
	}

	conn, err := nats.Connect(*url, options...)
	if err != nil {
		log.Fatalf("connecting to nats at %s: %v\n"+
			"  an \"Authorization Violation\" here is a missing or wrong password: the bus wants the\n"+
			"  controlplane user (NATS_CONTROLPLANE_PASSWORD from .env), because the agent user is\n"+
			"  deliberately not allowed to read the event stream.", redactURL(*url), err)
	}

	// Closed is how the library says the connection is finished with, and it is
	// reachable two ways that mean opposite things: the drain below asked for
	// it, or it died in a way unlimited reconnects cannot recover from (a
	// credential the server rejects twice, say). A consumer that stays up in the
	// second state is the failure this option set exists to prevent, so it exits
	// and lets a supervisor restart something that connects from scratch.
	closed := make(chan struct{})
	conn.SetClosedHandler(func(*nats.Conn) { close(closed) })

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	var subscription *nats.Subscription
	if *durable != "" {
		js, err := conn.JetStream()
		if err != nil {
			log.Fatalf("jetstream unavailable, so a durable consumer is not possible: %v", err)
		}
		subscription, err = js.Subscribe(pattern, handle, nats.Durable(*durable), nats.DeliverAll(), nats.ManualAck())
		if err != nil {
			if errors.Is(err, nats.ErrNoMatchingStream) {
				log.Fatalf("no jetstream stream covers %s.\n"+
					"  the controlplane creates the EVENTS stream at startup, and only when its nats has\n"+
					"  jetstream enabled (the compose stack runs nats with -js). check that a controlplane\n"+
					"  has connected to this server, or drop -durable to subscribe live-only.", pattern)
			}
			log.Fatalf("subscribing durably to %s: %v", pattern, err)
		}
		log.Printf("consuming %s as durable %q", pattern, *durable)
	} else {
		subscription, err = conn.Subscribe(pattern, handle)
		if err != nil {
			log.Fatalf("subscribing to %s: %v", pattern, err)
		}
		log.Printf("consuming %s (live only; pass -durable to resume across restarts)", pattern)
	}

	// nats.go lets a subscription buffer 512k messages or 64MB before it drops
	// as a slow consumer, which on a fleet-wide subject is a lot of memory
	// reached long after the consumer stopped being useful. Smaller numbers make
	// the drop a decision, and the error handler above says when it happens.
	if err := subscription.SetPendingLimits(4096, 16*1024*1024); err != nil {
		log.Printf("could not bound the pending queue: %v", err)
	}

	select {
	case <-stop:
	case <-closed:
		log.Fatal("the nats connection closed and will not come back; exiting so a supervisor can restart us")
	}

	// Drain, not Close, and then wait for it.
	//
	// Drain unsubscribes, lets the events already handed to the callback finish,
	// flushes the acks those handlers produced, and only then closes the
	// connection - all of it asynchronously. A deferred conn.Drain() at the top
	// of main starts that and then returns straight into process exit, so not
	// one in-flight event finishes and every un-acked message is redelivered to
	// the next run. Waiting for the closed handler is what makes the log line
	// below true.
	log.Println("draining: finishing the events already in flight")
	if err := conn.Drain(); err != nil {
		log.Printf("draining: %v", err)
	}
	select {
	case <-closed:
	case <-time.After(drainTimeout + time.Second):
		log.Printf("drain did not finish within %s; exiting anyway", drainTimeout)
	}
}

// subjectFor turns -org and -subject into the subject to subscribe to. An
// explicit -subject wins, because it is the escape hatch for the whole grammar;
// -org is the common case spelled safely, so nobody has to remember which
// position the organisation token occupies.
func subjectFor(org, subject string) string {
	if subject != "" {
		return subject
	}
	if org == "" {
		return "events.>"
	}
	return "events." + org + ".>"
}

// reportAsyncError says the two things the library reports asynchronously, both
// of which otherwise present as a consumer that is connected and receiving
// nothing.
//
// A permissions violation is what the agent credential gets for subscribing to
// events.> - the subscribe call itself succeeds, and the refusal arrives here
// afterwards. A slow consumer is the documented drop: this process could not
// keep up and the messages are gone, which is indistinguishable from a quiet
// fleet unless something says so.
func reportAsyncError(_ *nats.Conn, subscription *nats.Subscription, err error) {

	on := ""
	if subscription != nil {
		on = " on " + subscription.Subject
	}

	switch {
	case errors.Is(err, nats.ErrSlowConsumer):
		log.Printf("slow consumer%s: events were dropped because this process could not keep up. "+
			"do less in handle, or hand the work to a queue", on)
	case errors.Is(err, nats.ErrPermissionViolation), errors.Is(err, nats.ErrAuthorization):
		log.Printf("the broker refused this subscription%s: %v. this credential may not read that "+
			"subject: the controlplane user reads all of events.>, the agent user none of it, and a "+
			"consumer user only its own organisation (packaging/nats/nats.conf)", on, err)
	default:
		log.Printf("nats error%s: %v", on, err)
	}
}

// handle is the part you replace. Everything above is connection management.
// The ack comes after the work, not before: an ack is the promise that this
// event has been dealt with, so acking first turns a crash mid-write into a
// silently lost event, and ManualAck is set for exactly this reason. A
// malformed message is dropped rather than fatal, since one bad payload must
// not end a subscription that is otherwise working.
//
// Whatever you do with an event goes here - index it, forward it, page on it.
// This prints the shape so the fields are visible while you are deciding, and
// treats a converge result as a worked "returner", everything a converge
// reported being the closest equivalent to what salt's returners are usually
// wired up for.
//
// The organisation is printed, not just matched on, because every event on a
// multi-tenant bus carries one and a consumer that drops it is an audit trail
// that cannot say whose fleet it describes. It is "none" when the controlplane
// runs with authentication off.
func handle(message *nats.Msg) {

	defer func() { _ = message.Ack() }()

	var event types.Event
	if err := json.Unmarshal(message.Data, &event); err != nil {
		log.Printf("undecodable event on %s: %v", message.Subject, err)
		return
	}

	fmt.Printf("%s  %-36s %-14s %-24s %s\n",
		event.Timestamp.Format(time.RFC3339),
		orDash(event.OrgId),
		event.Category+"."+event.Name,
		orDash(event.AgentId),
		compact(event.Data))

	if event.Category == "state" && event.Name == "result" {
		if status, ok := event.Data["status"].(string); ok && status == "failed" {
			log.Printf("converge failed on %s: %v", event.AgentId, event.Data["error"])
		}
	}
}

// compact renders an event's data for a human, in key order: Go randomises map
// iteration, so the unsorted form printed the same event differently every run
// and made two lines impossible to compare.
func compact(data map[string]interface{}) string {
	if len(data) == 0 {
		return ""
	}
	keys := make([]string, 0, len(data))
	for key := range data {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, key := range keys {
		parts = append(parts, fmt.Sprintf("%s=%v", key, data[key]))
	}
	return strings.Join(parts, " ")
}

func orDash(value string) string {
	if value == "" {
		return "-"
	}
	return value
}

// redactURL drops any userinfo before a url reaches a log line, since NATS_URL
// is where the compose stack keeps the bus password.
func redactURL(url string) string {
	if at := strings.LastIndex(url, "@"); at >= 0 {
		if scheme := strings.Index(url, "://"); scheme >= 0 && scheme+3 <= at {
			return url[:scheme+3] + "***@" + url[at+1:]
		}
	}
	return url
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
