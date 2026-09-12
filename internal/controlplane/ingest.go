package controlplane

import (
	"hash/fnv"
	"log/slog"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Fleet ingest: what happens between a message arriving from NATS and being
// handled.
//
// nats.go delivers an asynchronous subscription's messages on one goroutine, in
// order. Every heartbeat, registration, ack and result from the entire fleet
// arrives on the single "controlplane" subject, so handling them in the callback
// meant handling them one at a time - and handleTaskResult alone reads the task,
// scrubs it, updates it, reads the agent, records an inventory and may write a
// converged sha, which is five or more synchronous database round trips. At a
// millisecond each that caps the whole deployment at a few hundred messages a
// second whatever the database and the broker could actually do, and any one
// slow query stalls the heartbeats that decide which agents are online.
//
// The queue below is the same trade the event publisher already makes in the
// other direction: get off the bus goroutine, and bound what is allowed to
// accumulate.

// ingestShards is how many messages may be handled at once.
//
// Sized against the database pool rather than the CPU, because these handlers
// are almost entirely database round trips. It sits below the default pool so a
// saturated ingest still leaves connections for the API, the render sweep and
// gitsync.
const ingestShards = 12

// ingestDepth is how many messages one shard may hold before its producer waits.
//
// Deep enough to absorb the burst a fleet-wide converge lands - a thousand
// results arriving together - and shallow enough that a wedged handler is
// noticed as backpressure rather than as unbounded memory.
const ingestDepth = 256

// ingestBlockedAfter is how long a full shard waits before it says so. A
// controlplane that cannot keep up should be visible in the log rather than
// only in a latency graph.
const ingestBlockedAfter = 5 * time.Second

// ingest is the fleet's inbound message queue: a fixed set of workers, each
// owning a shard of the agents.
type ingest struct {
	shards []chan *types.Message
	done   sync.WaitGroup
}

// startIngest builds the queue and its workers. handle is called once per
// message, on whichever worker owns that agent.
func startIngest(handle func(*types.Message)) *ingest {

	queue := &ingest{shards: make([]chan *types.Message, ingestShards)}

	for i := range queue.shards {
		shard := make(chan *types.Message, ingestDepth)
		queue.shards[i] = shard

		queue.done.Add(1)
		go func() {
			defer queue.done.Done()
			for message := range shard {
				// Guarded per message, not per worker: a panic on one agent's
				// report must not take the worker down and strand every other
				// agent that hashes to the same shard.
				func() {
					defer panics.Guard("handling a " + string(message.Type) + " from " + message.AgentId)
					handle(message)
				}()
			}
		}()
	}

	return queue
}

// submit routes a message to the worker that owns its agent.
//
// Sharded by agent id rather than round-robin, because per-agent ordering is
// real: a registration has to be handled before the heartbeat that follows it,
// and a task's ack before its result. Ordering *between* agents was never
// promised by anything and is not preserved here.
//
// A full shard blocks rather than drops. Dropping a heartbeat marks a live host
// offline and dropping a result leaves a task to be swept as timed out, so the
// only honest response to being overwhelmed is to stop reading from the bus and
// let NATS apply the backpressure - which is exactly what the callback did
// before, for every message rather than for one busy agent's.
func (q *ingest) submit(message *types.Message) {

	shard := q.shards[0]
	if len(q.shards) > 1 {
		hash := fnv.New32a()
		hash.Write([]byte(message.AgentId))
		shard = q.shards[hash.Sum32()%uint32(len(q.shards))]
	}

	select {
	case shard <- message:
		return
	default:
	}

	slow := time.NewTimer(ingestBlockedAfter)
	defer slow.Stop()

	select {
	case shard <- message:
	case <-slow.C:
		slog.Warn("fleet ingest is falling behind; the message bus is being held up",
			slog.String("agent_id", message.AgentId),
			slog.String("type", string(message.Type)))
		shard <- message
	}
}

// stop closes the shards and waits for the messages already accepted to be
// handled. A result that reached the queue has been taken off the bus, so
// dropping it here would lose it entirely.
func (q *ingest) stop() {
	for _, shard := range q.shards {
		close(shard)
	}
	q.done.Wait()
}
