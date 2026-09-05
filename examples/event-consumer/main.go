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
//	go run ./examples/event-consumer -nats nats://localhost:4222 -token "$NATS_TOKEN"
//	go run ./examples/event-consumer -subject 'events.*.state.result'   # converges only
//	go run ./examples/event-consumer -durable my-sink                   # resume where it stopped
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
// controlplane logs that it dropped them.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/kontrolplane/konfig/pkg/types"
)

// main subscribes to the fleet's event stream and hands each event to handle.
//
// The subject grammar is the filter. `events.>` is everything; narrowing it is
// how a consumer subscribes to one organisation, one category, or one event
// without decoding and discarding the rest:
//
//	events.>                      every event, every organisation
//	events.<org-uuid>.>           one organisation
//	events.*.beacon.>             every beacon firing
//	events.*.state.result         every converge result
//	events.*.config.sync_failed   the one an on-call channel wants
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

	url := flag.String("nats", envOr("NATS_URL", nats.DefaultURL), "nats server url")
	token := flag.String("token", os.Getenv("NATS_TOKEN"), "nats auth token (NATS_TOKEN)")
	subject := flag.String("subject", "events.>", "subject to subscribe to")
	durable := flag.String("durable", "", "jetstream durable name; empty subscribes live-only")
	flag.Parse()

	options := []nats.Option{
		nats.Name("konfig-event-consumer"),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(time.Second),
		nats.ReconnectJitter(time.Second, 5*time.Second),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			log.Printf("disconnected: %v", err)
		}),
		nats.ReconnectHandler(func(c *nats.Conn) {
			log.Printf("reconnected to %s", c.ConnectedUrl())
		}),
	}
	if *token != "" {
		options = append(options, nats.Token(*token))
	}

	conn, err := nats.Connect(*url, options...)
	if err != nil {
		log.Fatalf("connecting to nats at %s: %v", *url, err)
	}
	defer conn.Drain()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	if *durable != "" {
		js, err := conn.JetStream()
		if err != nil {
			log.Fatalf("jetstream unavailable, so a durable consumer is not possible: %v", err)
		}
		if _, err := js.Subscribe(*subject, handle, nats.Durable(*durable), nats.DeliverAll(), nats.ManualAck()); err != nil {
			if strings.Contains(err.Error(), "no stream") {
				log.Fatalf("no jetstream stream covers %s.\n"+
					"  the controlplane creates the EVENTS stream at startup, and only when its nats has\n"+
					"  jetstream enabled (the compose stack runs nats with -js). check that a controlplane\n"+
					"  has connected to this server, or drop -durable to subscribe live-only.", *subject)
			}
			log.Fatalf("subscribing durably to %s: %v", *subject, err)
		}
		log.Printf("consuming %s as durable %q", *subject, *durable)
	} else {
		if _, err := conn.Subscribe(*subject, handle); err != nil {
			log.Fatalf("subscribing to %s: %v", *subject, err)
		}
		log.Printf("consuming %s (live only; pass -durable to resume across restarts)", *subject)
	}

	<-stop
	log.Println("draining")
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
func handle(message *nats.Msg) {

	defer func() { _ = message.Ack() }()

	var event types.Event
	if err := json.Unmarshal(message.Data, &event); err != nil {
		log.Printf("undecodable event on %s: %v", message.Subject, err)
		return
	}

	fmt.Printf("%s  %-14s %-24s %s\n",
		event.Timestamp.Format(time.RFC3339),
		event.Category+"."+event.Name,
		orDash(event.AgentId),
		compact(event.Data))

	if event.Category == "state" && event.Name == "result" {
		if status, ok := event.Data["status"].(string); ok && status == "failed" {
			log.Printf("converge failed on %s: %v", event.AgentId, event.Data["error"])
		}
	}
}

func compact(data map[string]interface{}) string {
	if len(data) == 0 {
		return ""
	}
	parts := make([]string, 0, len(data))
	for key, value := range data {
		parts = append(parts, fmt.Sprintf("%s=%v", key, value))
	}
	return strings.Join(parts, " ")
}

func orDash(value string) string {
	if value == "" {
		return "-"
	}
	return value
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
