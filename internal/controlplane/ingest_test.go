package controlplane

import (
	"sync"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Per-agent ordering is the property the sharding exists to keep. A
// registration handled after the heartbeat that followed it, or a result before
// its ack, is a fleet state that never happened.
func TestIngestKeepsOneAgentsMessagesInOrder(t *testing.T) {

	const messages = 200

	var mu sync.Mutex
	seen := map[string][]string{}

	var handled sync.WaitGroup
	handled.Add(messages * 2)

	queue := startIngest(func(message *types.Message) {
		mu.Lock()
		seen[message.AgentId] = append(seen[message.AgentId], message.TaskId)
		mu.Unlock()
		handled.Done()
	})

	for i := 0; i < messages; i++ {
		queue.submit(&types.Message{AgentId: "web-01", TaskId: order(i)})
		queue.submit(&types.Message{AgentId: "db-01", TaskId: order(i)})
	}

	handled.Wait()
	queue.stop()

	for _, agent := range []string{"web-01", "db-01"} {
		got := seen[agent]
		if len(got) != messages {
			t.Fatalf("%s: handled %d messages, want %d", agent, len(got), messages)
		}
		for i, id := range got {
			if id != order(i) {
				t.Fatalf("%s: message %d was %s, want %s: the shard reordered one agent's stream", agent, i, id, order(i))
			}
		}
	}
}

// Different agents are handled concurrently, which is the whole point: before
// this the fleet's entire inbound stream was one goroutine, so one slow database
// round trip stalled every other host's liveness.
//
// Asserted by making the handler block until enough agents are inside it at
// once. If the queue were still serial this would deadlock and fail on the
// deadline rather than passing.
func TestIngestHandlesDifferentAgentsConcurrently(t *testing.T) {

	const want = 4

	arrived := make(chan struct{}, want)
	release := make(chan struct{})

	queue := startIngest(func(message *types.Message) {
		arrived <- struct{}{}
		<-release
	})
	defer queue.stop()

	// Names chosen only so they are distinct; which shard each lands in does not
	// matter, only that four can be in flight at once.
	for i := 0; i < want; i++ {
		go queue.submit(&types.Message{AgentId: "host-" + order(i)})
	}

	deadline := time.After(5 * time.Second)
	for i := 0; i < want; i++ {
		select {
		case <-arrived:
		case <-deadline:
			t.Fatalf("only %d of %d agents were being handled at once: ingest is still serialised", i, want)
		}
	}

	close(release)
}

// A message that reached the queue has already been taken off the bus, so
// stopping has to finish it rather than drop it - a dropped result is a task
// that gets swept as timed out.
func TestIngestDrainsWhatItAcceptedBeforeStopping(t *testing.T) {

	var mu sync.Mutex
	handled := 0

	queue := startIngest(func(message *types.Message) {
		time.Sleep(time.Millisecond)
		mu.Lock()
		handled++
		mu.Unlock()
	})

	const submitted = 50
	for i := 0; i < submitted; i++ {
		queue.submit(&types.Message{AgentId: "web-" + order(i)})
	}

	queue.stop()

	mu.Lock()
	defer mu.Unlock()
	if handled != submitted {
		t.Errorf("handled %d of %d accepted messages before stopping", handled, submitted)
	}
}

// A panic on one agent's message must not take out the worker, because that
// worker owns a whole shard of the fleet - every other agent hashing to it would
// stop being handled for the life of the process.
func TestIngestSurvivesAPanickingHandler(t *testing.T) {

	var mu sync.Mutex
	handled := 0

	queue := startIngest(func(message *types.Message) {
		if message.TaskId == "poison" {
			panic("the report was not the shape we expected")
		}
		mu.Lock()
		handled++
		mu.Unlock()
	})

	// Same agent id throughout, so every message lands on the same worker as the
	// one that panics.
	queue.submit(&types.Message{AgentId: "web-01", TaskId: "poison"})
	for i := 0; i < 10; i++ {
		queue.submit(&types.Message{AgentId: "web-01", TaskId: order(i)})
	}
	queue.stop()

	mu.Lock()
	defer mu.Unlock()
	if handled != 10 {
		t.Errorf("handled %d messages after a panic, want 10: the worker died with it", handled)
	}
}

func order(i int) string {
	return string(rune('a'+i/26)) + string(rune('a'+i%26))
}
