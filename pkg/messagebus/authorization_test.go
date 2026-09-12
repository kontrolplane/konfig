package messagebus_test

import (
	"os"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

// The deployed broker's subject permissions, checked against a real server.
//
// packaging/nats/nats.conf is the fix for a bus that had no authorization at
// all: one shared token, no subject permissions, so any managed host could read
// every organisation's event stream and - worse - publish desired state to any
// other host, which is arbitrary configuration and therefore arbitrary code.
//
// A config file is exactly the kind of thing that looks right and does nothing,
// so this asserts the refusals rather than the file's contents. Opt-in, because
// it needs a broker started with that config:
//
//	docker run -d --name konfig-authz-nats -p 44223:4222 \
//	  -e NATS_CONTROLPLANE_PASSWORD=cp-secret -e NATS_AGENT_PASSWORD=agent-secret \
//	  -v "$PWD/packaging/nats/nats.conf:/etc/nats/nats.conf:ro" \
//	  nats:2.14.6 -js -c /etc/nats/nats.conf
//	KONFIG_TEST_AUTHZ_NATS_URL=localhost:44223 go test ./pkg/messagebus/
func TestBrokerPermissionsRefuseWhatTheyClaimTo(t *testing.T) {

	address := os.Getenv("KONFIG_TEST_AUTHZ_NATS_URL")
	if address == "" {
		t.Skip("set KONFIG_TEST_AUTHZ_NATS_URL to a broker running packaging/nats/nats.conf")
	}

	agent, err := nats.Connect("nats://agent:agent-secret@" + address)
	if err != nil {
		t.Fatalf("the agent credential could not connect: %v", err)
	}
	defer agent.Close()

	controlplane, err := nats.Connect("nats://controlplane:cp-secret@" + address)
	if err != nil {
		t.Fatalf("the controlplane credential could not connect: %v", err)
	}
	defer controlplane.Close()

	// A permission violation is asynchronous: the server reports it on the
	// connection's error handler rather than failing the publish, so that is
	// where the answer is.
	violations := make(chan error, 8)
	agent.SetErrorHandler(func(_ *nats.Conn, _ *nats.Subscription, err error) { violations <- err })

	refused := func(t *testing.T, attempt func() error) bool {
		t.Helper()
		for len(violations) > 0 {
			<-violations
		}
		if err := attempt(); err != nil {
			t.Fatalf("the operation failed before the server could judge it: %v", err)
		}
		agent.Flush()
		select {
		case <-violations:
			return true
		case <-time.After(300 * time.Millisecond):
			return false
		}
	}

	t.Run("an agent may talk to the controlplane", func(t *testing.T) {
		if refused(t, func() error { return agent.Publish("controlplane", []byte("{}")) }) {
			t.Error("an agent cannot publish its heartbeats and results: the fleet is deaf")
		}
	})

	t.Run("an agent may listen for its own tasks", func(t *testing.T) {
		if refused(t, func() error { _, err := agent.Subscribe("agent.web-01", func(*nats.Msg) {}); return err }) {
			t.Error("an agent cannot receive desired state: nothing converges")
		}
	})

	t.Run("an agent may not dispatch to another host", func(t *testing.T) {
		if !refused(t, func() error { return agent.Publish("agent.db-01", []byte("{}")) }) {
			t.Error("an agent can hand another host desired state, which is arbitrary configuration and so arbitrary code")
		}
	})

	t.Run("an agent may not read the fleet event stream", func(t *testing.T) {
		if !refused(t, func() error { _, err := agent.Subscribe("events.>", func(*nats.Msg) {}); return err }) {
			t.Error("an agent can read every organisation's fleet activity")
		}
	})

	t.Run("an agent may not forge a fleet event", func(t *testing.T) {
		if !refused(t, func() error { return agent.Publish("events.some-org.agent.offline", []byte("{}")) }) {
			t.Error("an agent can publish events, which are what reactors act on")
		}
	})

	t.Run("an agent may not subscribe to everything", func(t *testing.T) {
		if !refused(t, func() error { _, err := agent.Subscribe(">", func(*nats.Msg) {}); return err }) {
			t.Error("an agent can subscribe to the whole bus")
		}
	})

	// The permissions are worthless if they also stop the controlplane working,
	// and that failure would show up as a fleet that quietly does nothing.
	t.Run("the controlplane is unrestricted", func(t *testing.T) {
		if err := controlplane.Publish("agent.web-01", []byte("{}")); err != nil {
			t.Errorf("the controlplane could not dispatch to an agent: %v", err)
		}
		if _, err := controlplane.Subscribe("events.>", func(*nats.Msg) {}); err != nil {
			t.Errorf("the controlplane could not read the event stream: %v", err)
		}
		controlplane.Flush()
	})
}
