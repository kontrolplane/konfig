// The benchmark harness for the roadmap's "quick" pillar: N simulated agents
// in one process against a real controlplane + NATS, measuring what konfig
// itself adds to a fleet operation. Simulated agents speak the real protocol
// (register, task ack, task result) but answer every task instantly, so the
// numbers isolate controlplane + message-bus overhead from resource execution.
//
// It measures, over -runs samples each:
//   - ping fan-out: time to the first streamed result and to job completion
//   - converge fan-out: the same, with a rendered per-agent desired state
//
// -max-first / -max-complete turn the medians into pass/fail thresholds, so CI
// can fail on a fan-out latency regression.
//
// What the numbers measure, and what they do not.
//
// The fleet is simulated: N agent identities in one process, answering instantly.
// By default they all share a single nats connection, one subscription per
// agent, which is what the figures quoted in the README were measured on. So a
// "1000 agent" run is 1000 subjects, 1000 subscriptions and 1000 results
// arriving over one TCP connection - it measures the controlplane's dispatch and
// the broker's subject fan-out, and nothing about per-connection cost: 1000
// sockets, 1000 read and write buffer pairs, 1000 ping cycles, the kernel's
// accept path, and the reconnect storm a real fleet produces when a broker
// restarts are all absent. Nor is any resource executed, which is the point:
// what is left is what konfig itself adds.
//
// -connections opens that many real connections and spreads the agents over
// them, so the per-connection cost can be put back in deliberately (-agents 1000
// -connections 1000 is a fleet's worth of sockets). It defaults to 1 so an
// existing number stays comparable with the ones already published, and the
// report line says which it was. Against a broker without JetStream, which is
// what `make bench` starts, each connection logs one "events are live-only"
// line, so a large -connections run is noisy on stderr; the measurements are on
// stdout.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

var (
	mu        sync.Mutex
	seen      int
	lastSeen  time.Time
	firstSeen time.Time
	runStart  time.Time
)

func noteTask() {
	mu.Lock()
	defer mu.Unlock()
	seen++
	now := time.Now()
	if seen == 1 {
		firstSeen = now
	}
	lastSeen = now
}

const benchFact = "bench" // every simulated agent carries role=bench

// main drives a synthetic fleet against a running controlplane.
//
// A controlplane with a database has authentication on, which is the whole
// point of benchmarking against one: the published numbers were measured in
// memory mode, where there is no JWT middleware in front of any of this. The
// session token is trimmed, because a token piped in from a shell almost always
// arrives with a newline and net/http drops the cookie rather than the newline.
//
// In postgres mode the simulated agents have to enrol into the caller's
// organisation, or the API scopes them out of every read and the run measures
// nothing - an agent with no organisation is deliberately visible to none. That
// enrolment happens after the session token is set, since it needs it. Every
// agent is then given a small manual state, so a converge renders and
// dispatches real per-agent desired state rather than an empty one.
func main() {

	agents := flag.Int("agents", 100, "number of simulated agents")
	runs := flag.Int("runs", 5, "samples per measurement")
	natsURL := flag.String("nats", "nats://localhost:4222", "NATS URL")
	connections := flag.Int("connections", 1, "real NATS connections to spread the agents over (1: every agent shares one, as the published numbers were measured)")
	controlplane := flag.String("controlplane", "http://localhost:10720", "controlplane base URL")
	maxFirst := flag.Duration("max-first", 0, "fail when the median time to first result exceeds this (0 disables)")
	maxComplete := flag.Duration("max-complete", 0, "fail when the median time to completion exceeds this (0 disables)")
	token := flag.String("token", "", "controlplane session token (postgres mode; the JWT middleware is part of what is being measured)")
	flag.Parse()

	sessionToken = strings.TrimSpace(*token)

	if sessionToken != "" {
		fetched, err := fetchAgentToken(*controlplane)
		if err != nil {
			fatalf("fetching the organisation agent token: %v", err)
		}
		agentToken = fetched
	}

	if *connections < 1 {
		*connections = 1
	}
	if *connections > *agents {
		*connections = *agents
	}

	buses := make([]*messagebus.MessageBus, 0, *connections)
	for i := 0; i < *connections; i++ {
		bus, err := messagebus.NewMessageBus(*natsURL)
		if err != nil {
			fatalf("connecting to NATS (connection %d of %d): %v", i+1, *connections, err)
		}
		buses = append(buses, bus)
	}
	defer func() {
		for _, bus := range buses {
			bus.Close()
		}
	}()

	fleet := startAgents(buses, *agents)
	ids := identifiers(fleet)
	defer cleanupAgents(*controlplane, ids)

	if err := waitOnline(*controlplane, *agents); err != nil {
		fatalf("%v", err)
	}
	fmt.Printf("%d simulated agents online over %d nats connection(s)\n", *agents, *connections)

	pingFirst, pingComplete := sampleJobs(*controlplane, "ping", *runs)
	report("ping fan-out", *agents, *connections, pingFirst, pingComplete)

	document := []byte("file \"bench\" {\n  path = \"/tmp/konfig-bench\"\n  content = \"bench ${hostname}\"\n}\n")
	for _, id := range ids {
		if _, err := do("POST", *controlplane+"/agents/"+id+"/apply", document); err != nil {
			fatalf("applying state to %s: %v", id, err)
		}
	}

	convergeFirst, convergeComplete := sampleJobs(*controlplane, "converge", *runs)
	report("converge fan-out", *agents, *connections, convergeFirst, convergeComplete)

	failed := false
	if *maxFirst > 0 && median(pingFirst) > *maxFirst {
		fmt.Printf("FAIL: median time to first result %v exceeds %v\n", median(pingFirst), *maxFirst)
		failed = true
	}
	if *maxComplete > 0 && median(pingComplete) > *maxComplete {
		fmt.Printf("FAIL: median time to completion %v exceeds %v\n", median(pingComplete), *maxComplete)
		failed = true
	}
	if failed {
		os.Exit(1)
	}
}

// simulatedAgent is one bench agent and the connection it lives on. A real
// agent is a process with a connection to itself, so which connection carried a
// message has to stay attached to the agent: the heartbeat and the results have
// to travel the same way the task did, or -connections would measure the
// dispatch on one connection and the answers on another.
type simulatedAgent struct {
	id  string
	bus *messagebus.MessageBus
}

// identifiers is the fleet's agent ids, for the api calls that only need those.
func identifiers(fleet []simulatedAgent) []string {
	ids := make([]string, 0, len(fleet))
	for _, agent := range fleet {
		ids = append(ids, agent.id)
	}
	return ids
}

// startAgents registers count simulated agents, spread round-robin over the
// given connections, and returns them. Each subscribes to its task subject and
// answers instantly: ack, then a canned result.
//
// Round-robin rather than contiguous blocks, so a run with fewer connections
// than agents still spreads one job's fan-out across all of them rather than
// aiming it at whichever connection happens to hold the matching ids.
//
// Keep the fleet online: without heartbeats agents drop offline after 30s,
// which a longer run at 1000 agents would hit and undercount the fan-out.
func startAgents(buses []*messagebus.MessageBus, count int) []simulatedAgent {

	fleet := make([]simulatedAgent, 0, count)
	for i := 0; i < count; i++ {
		id := fmt.Sprintf("bench-%04d", i)
		bus := buses[i%len(buses)]
		fleet = append(fleet, simulatedAgent{id: id, bus: bus})

		agentId := id
		err := bus.SubscribeAgent(agentId, func(message *types.Message) {
			if message.Type != types.MessageTypeTask {
				return
			}
			noteTask()
			bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeTaskAck, AgentId: agentId, TaskId: message.TaskId, Timestamp: time.Now(),
			})
			bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeTaskResult, AgentId: agentId, TaskId: message.TaskId,
				Payload:   types.MustPayload(map[string]interface{}{"result": "pong"}),
				Timestamp: time.Now(),
			})
		})
		if err != nil {
			fatalf("subscribing agent %s: %v", agentId, err)
		}

		bus.PublishToControlplane(&types.Message{
			Type: types.MessageTypeRegister, AgentId: agentId,
			Payload: types.MustPayload(map[string]interface{}{
				"name":  agentId,
				"token": agentToken,
				"facts": map[string]interface{}{"role": benchFact, "hostname": agentId},
			}),
			Timestamp: time.Now(),
		})
	}

	go heartbeat(fleet)

	return fleet
}

// heartbeat refreshes every simulated agent's last-seen on a 10-second beat, the
// same cadence the real agent uses, so the fleet stays online for the run. Each
// beat goes out over that agent's own connection, like a real one's would.
func heartbeat(fleet []simulatedAgent) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		for _, agent := range fleet {
			agent.bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeHeartbeat, AgentId: agent.id,
				Payload: types.MustPayload(map[string]interface{}{
					"name":  agent.id,
					"token": agentToken,
					"facts": map[string]interface{}{"role": benchFact, "hostname": agent.id},
				}),
				Timestamp: time.Now(),
			})
		}
	}
}

// waitOnline polls the agent list until count bench agents are online.
func waitOnline(controlplane string, count int) error {

	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		data, err := do("GET", controlplane+"/agents", nil)
		if err == nil {
			var agents []types.Agent
			online := 0
			if json.Unmarshal(data, &agents) == nil {
				for _, agent := range agents {
					if agent.Facts["role"] == benchFact && agent.Status == types.AgentStatusOnline {
						online++
					}
				}
			}
			if online >= count {
				return nil
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	return fmt.Errorf("timed out waiting for %d bench agents to come online", count)
}

// sampleJobs runs the function against the bench fleet -runs times and returns
// the per-run time to first streamed result and to job completion.
func sampleJobs(controlplane, function string, runs int) (first, complete []time.Duration) {

	for i := 0; i < runs; i++ {
		f, c, err := measureJob(controlplane, function)
		if err != nil {
			fatalf("%s run %d: %v", function, i+1, err)
		}
		first = append(first, f)
		complete = append(complete, c)
	}
	return first, complete
}

// measureJob dispatches one fleet job and, from its SSE stream, measures the
// time from dispatch to the first agent result and to the final done event.
func measureJob(controlplane, function string) (first, complete time.Duration, err error) {

	request := map[string]interface{}{
		"selector": map[string]interface{}{
			"requirements": []map[string]string{{"fact": "role", "operator": "equals", "value": benchFact}},
		},
		"function": function,
	}
	body, _ := json.Marshal(request)

	mu.Lock()
	seen, firstSeen, lastSeen = 0, time.Time{}, time.Time{}
	mu.Unlock()

	start := time.Now()
	data, err := do("POST", controlplane+"/run", body)
	if err != nil {
		return 0, 0, err
	}
	dispatch := time.Since(start)

	var response struct {
		Job types.Job `json:"job"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return 0, 0, fmt.Errorf("decoding run response: %w", err)
	}

	streamRequest, err := http.NewRequest(http.MethodGet, controlplane+"/jobs/"+response.Job.Id+"/stream", nil)
	if err != nil {
		return 0, 0, err
	}
	authorize(streamRequest)

	stream, err := http.DefaultClient.Do(streamRequest)
	if err != nil {
		return 0, 0, err
	}
	defer stream.Body.Close()

	scanner := bufio.NewScanner(stream.Body)
	scanner.Buffer(make([]byte, 0, 1024*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "event: result" && first == 0 {
			first = time.Since(start)
		}
		if line == "event: done" {
			mu.Lock()
			n, fs, ls := seen, firstSeen, lastSeen
			mu.Unlock()
			fmt.Printf("  [probe] dispatch(POST /run)=%v  in-process first task=%v  all %d tasks received=%v  sse first=%v sse complete=%v\n",
				dispatch.Round(time.Millisecond), fs.Sub(start).Round(time.Millisecond), n, ls.Sub(start).Round(time.Millisecond),
				first.Round(time.Millisecond), time.Since(start).Round(time.Millisecond))
			return first, time.Since(start), nil
		}
	}
	return 0, 0, fmt.Errorf("job stream ended before the job completed")
}

func cleanupAgents(controlplane string, ids []string) {
	for _, id := range ids {
		do("DELETE", controlplane+"/agents/"+id, nil)
	}
}

// agentToken is the organisation enrolment token the simulated agents present,
// so they land in the caller's organisation rather than unassigned. Empty in
// memory mode, where there are no organisations.
var agentToken string

// fetchAgentToken reads the caller organisation's enrolment token.
func fetchAgentToken(controlplane string) (string, error) {

	body, err := do(http.MethodGet, controlplane+"/organisation/agent-token", nil)
	if err != nil {
		return "", err
	}

	var reply struct {
		AgentToken string `json:"agent_token"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return "", err
	}
	return reply.AgentToken, nil
}

// sessionToken is sent with every request when the controlplane has
// authentication on. Package-level because `do` is called from everywhere and
// threading it through would say nothing a reader needs.
var sessionToken string

// authorize attaches the session cookie the controlplane expects, the same way
// the CLI does.
func authorize(request *http.Request) {
	if sessionToken != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: sessionToken})
	}
}

func do(method, url string, body []byte) ([]byte, error) {

	request, err := http.NewRequest(method, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	authorize(request)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()

	buffer := &bytes.Buffer{}
	buffer.ReadFrom(response.Body)
	if response.StatusCode >= 300 {
		return nil, fmt.Errorf("%s %s: %s: %s", method, url, response.Status, strings.TrimSpace(buffer.String()))
	}
	return buffer.Bytes(), nil
}

// report prints one measurement, and names the number of connections beside the
// number of agents. A fan-out figure without it is not reproducible: the same
// 1000 agents over 1 connection and over 1000 are different measurements, and
// the published figures are the first.
func report(name string, agents, connections int, first, complete []time.Duration) {
	fmt.Printf("%-18s %d agents over %d connection(s): first result median %v (max %v), complete median %v (max %v)\n",
		name, agents, connections, median(first), max(first), median(complete), max(complete))
}

func median(samples []time.Duration) time.Duration {
	sorted := append([]time.Duration{}, samples...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	return sorted[len(sorted)/2]
}

func max(samples []time.Duration) time.Duration {
	longest := time.Duration(0)
	for _, sample := range samples {
		if sample > longest {
			longest = sample
		}
	}
	return longest
}

func fatalf(format string, args ...interface{}) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
