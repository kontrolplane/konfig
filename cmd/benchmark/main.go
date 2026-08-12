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
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

const benchFact = "bench" // every simulated agent carries role=bench

func main() {

	agents := flag.Int("agents", 100, "number of simulated agents")
	runs := flag.Int("runs", 5, "samples per measurement")
	natsURL := flag.String("nats", "nats://localhost:4222", "NATS URL")
	controlplane := flag.String("controlplane", "http://localhost:10720", "controlplane base URL")
	maxFirst := flag.Duration("max-first", 0, "fail when the median time to first result exceeds this (0 disables)")
	maxComplete := flag.Duration("max-complete", 0, "fail when the median time to completion exceeds this (0 disables)")
	flag.Parse()

	bus, err := messagebus.NewMessageBus(*natsURL)
	if err != nil {
		fatalf("connecting to NATS: %v", err)
	}
	defer bus.Close()

	ids := startAgents(bus, *agents)
	defer cleanupAgents(*controlplane, ids)

	if err := waitOnline(*controlplane, *agents); err != nil {
		fatalf("%v", err)
	}
	fmt.Printf("%d simulated agents online\n", *agents)

	pingFirst, pingComplete := sampleJobs(*controlplane, "ping", *runs)
	report("ping fan-out", *agents, pingFirst, pingComplete)

	// Give every agent a small manual state so a converge renders and
	// dispatches real per-agent desired state, not an empty one.
	document := []byte("file \"bench\" {\n  path = \"/tmp/konfig-bench\"\n  content = \"bench ${hostname}\"\n}\n")
	for _, id := range ids {
		if _, err := do("POST", *controlplane+"/agents/"+id+"/apply", document); err != nil {
			fatalf("applying state to %s: %v", id, err)
		}
	}

	convergeFirst, convergeComplete := sampleJobs(*controlplane, "converge", *runs)
	report("converge fan-out", *agents, convergeFirst, convergeComplete)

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

// startAgents registers count simulated agents on the bus and returns their
// ids. Each subscribes to its task subject and answers instantly: ack, then a
// canned result.
func startAgents(bus *messagebus.MessageBus, count int) []string {

	ids := make([]string, 0, count)
	for i := 0; i < count; i++ {
		id := fmt.Sprintf("bench-%04d", i)
		ids = append(ids, id)

		agentId := id
		err := bus.SubscribeAgent(agentId, func(message *types.Message) {
			if message.Type != types.MessageTypeTask {
				return
			}
			bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeTaskAck, AgentId: agentId, TaskId: message.TaskId, Timestamp: time.Now(),
			})
			bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeTaskResult, AgentId: agentId, TaskId: message.TaskId,
				Payload:   map[string]interface{}{"result": "pong"},
				Timestamp: time.Now(),
			})
		})
		if err != nil {
			fatalf("subscribing agent %s: %v", agentId, err)
		}

		bus.PublishToControlplane(&types.Message{
			Type: types.MessageTypeRegister, AgentId: agentId,
			Payload: map[string]interface{}{
				"name":  agentId,
				"facts": map[string]interface{}{"role": benchFact, "hostname": agentId},
			},
			Timestamp: time.Now(),
		})
	}

	// Keep the fleet online: without heartbeats agents drop offline after 30s,
	// which a longer run at 1000 agents would hit and undercount the fan-out.
	go heartbeat(bus, ids)

	return ids
}

// heartbeat refreshes every simulated agent's last-seen on a 10-second beat, the
// same cadence the real agent uses, so the fleet stays online for the run.
func heartbeat(bus *messagebus.MessageBus, ids []string) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		for _, id := range ids {
			bus.PublishToControlplane(&types.Message{
				Type: types.MessageTypeHeartbeat, AgentId: id,
				Payload: map[string]interface{}{
					"name":  id,
					"facts": map[string]interface{}{"role": benchFact, "hostname": id},
				},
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

	start := time.Now()
	data, err := do("POST", controlplane+"/run", body)
	if err != nil {
		return 0, 0, err
	}

	var response struct {
		Job types.Job `json:"job"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return 0, 0, fmt.Errorf("decoding run response: %w", err)
	}

	stream, err := http.Get(controlplane + "/jobs/" + response.Job.Id + "/stream")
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

func do(method, url string, body []byte) ([]byte, error) {

	request, err := http.NewRequest(method, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}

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

func report(name string, agents int, first, complete []time.Duration) {
	fmt.Printf("%-18s %d agents: first result median %v (max %v), complete median %v (max %v)\n",
		name, agents, median(first), max(first), median(complete), max(complete))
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
