package main

import (
	"fmt"
	"log/slog"
	"math/rand"
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	defaultNatsURL    = "nats://localhost:4222"
	heartbeatInterval = 10 * time.Second
	// heartbeatJitter spreads heartbeats across the fleet so agents that started
	// or reconnected together do not all beat on the same tick: a thundering herd
	// of writes on the controlplane and its database. Each interval is the base
	// plus a random fraction of this, and a one-time startup offset desyncs the
	// initial phase. note: jitter, not a controlplane-assigned schedule; add
	// central pacing only if a measured fleet still spikes.
	heartbeatJitter = 3 * time.Second
)

type Agent struct {
	id         string
	name       string
	token      string
	messageBus *messagebus.MessageBus
}

// NewAgent creates an agent that communicates over the given message bus. The
// token, when non-empty, is sent with register and heartbeat messages so the
// controlplane can reject agents that do not share the secret.
func NewAgent(id, name, token string, messageBus *messagebus.MessageBus) *Agent {
	return &Agent{
		id:         id,
		name:       name,
		token:      token,
		messageBus: messageBus,
	}
}

// Start subscribes to controlplane messages, registers the agent, and blocks while heartbeating.
func (a *Agent) Start() error {

	slog.Info("starting agent", slog.String("agent_id", a.id))

	err := a.messageBus.SubscribeAgent(a.id, a.handleMessage)
	if err != nil {
		return err
	}

	a.register()

	go a.heartbeat()

	select {}
}

func (a *Agent) register() {

	message := &types.Message{
		Type:    types.MessageTypeRegister,
		AgentId: a.id,
		Payload: map[string]interface{}{
			"name":  a.name,
			"token": a.token,
			"facts": collectFacts(),
		},
		Timestamp: time.Now(),
	}

	a.messageBus.PublishToControlplane(message)
}

const factsFilePath = "/etc/konfig/facts"

// collectFacts gathers the facts this agent reports: operator-defined custom
// facts (from the AGENT_FACTS env and an optional facts file) overlaid with the
// built-in hostname/os/arch, which always win so they cannot be spoofed.
func collectFacts() map[string]string {

	facts := map[string]string{}

	fileContents, err := os.ReadFile(factsFilePath)
	if err == nil {
		for key, value := range parseFacts(string(fileContents)) {
			facts[key] = value
		}
	}

	for key, value := range parseFacts(os.Getenv("AGENT_FACTS")) {
		facts[key] = value
	}

	hostname, _ := os.Hostname()
	facts["hostname"] = hostname
	facts["os"] = runtime.GOOS
	facts["arch"] = runtime.GOARCH
	facts["cpus"] = strconv.Itoa(runtime.NumCPU())
	if memory := memoryTotal(); memory != "" {
		facts["memory"] = memory
	}
	if ip := primaryIP(); ip != "" {
		facts["ip"] = ip
	}

	// Distro identity, so config can target agents by their Linux flavour
	// (`selector { fact = "distro" operator = "equals" value = "debian" }`).
	if id, version := osRelease(); id != "" {
		facts["distro"] = id
		if version != "" {
			facts["distro_version"] = version
		}
	}
	if release := kernelRelease(); release != "" {
		facts["kernel"] = release
	}

	// The detected package manager and init system, so config can branch on how
	// this host installs packages and manages services (apt vs apk, systemd vs
	// SysV): the natural axes for cross-distro state.
	if manager, err := detectPackageManager(); err == nil {
		facts["package_manager"] = manager.binary
	}
	if manager, err := detectServiceManager(); err == nil {
		facts["init"] = string(manager)
	}

	return facts
}

// primaryIP returns the host's primary IPv4 address: the source address the
// kernel would use to reach a public host. The UDP "dial" sends nothing, it
// only resolves the route, so this works offline. Empty when unavailable.
func primaryIP() string {
	conn, err := net.Dial("udp", "8.8.8.8:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok {
		return addr.IP.String()
	}
	return ""
}

// memoryTotal returns the host's total RAM as a human-readable string (e.g.
// "15.6 GiB"), read from /proc/meminfo's MemTotal. Empty when it cannot be
// determined (e.g. on macOS during development, which has no /proc). Unlike cpus
// (runtime.NumCPU), memory has no stdlib source, so it is read from the OS.
func memoryTotal() string {
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		// e.g. "MemTotal:       16333764 kB"
		if !strings.HasPrefix(line, "MemTotal:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			return ""
		}
		kib, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return ""
		}
		return humanizeKiB(kib)
	}
	return ""
}

// humanizeKiB formats a kibibyte count as the largest IEC unit that keeps the
// value >= 1, with one decimal unless the value is whole or large.
func humanizeKiB(kib int64) string {
	units := []string{"KiB", "MiB", "GiB", "TiB", "PiB"}
	value := float64(kib)
	unit := 0
	for value >= 1024 && unit < len(units)-1 {
		value /= 1024
		unit++
	}
	if value >= 100 || value == float64(int64(value)) {
		return fmt.Sprintf("%.0f %s", value, units[unit])
	}
	return fmt.Sprintf("%.1f %s", value, units[unit])
}

// osRelease reads the distro ID and version from /etc/os-release (empty when it
// is absent, e.g. on macOS during development).
func osRelease() (id, version string) {
	data, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return "", ""
	}
	return parseOSRelease(string(data))
}

// parseOSRelease extracts ID and VERSION_ID from os-release content.
func parseOSRelease(content string) (id, version string) {
	for _, line := range strings.Split(content, "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		value = strings.Trim(strings.TrimSpace(value), `"`)
		switch strings.TrimSpace(key) {
		case "ID":
			id = value
		case "VERSION_ID":
			version = value
		}
	}
	return id, version
}

// kernelRelease returns the running kernel release (`uname -r`), or empty when
// it cannot be determined.
func kernelRelease() string {
	output, err := probeOutput("uname", "-r")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}

// parseFacts reads `key=value` facts separated by commas or newlines, ignoring
// blank lines and entries without a key.
func parseFacts(raw string) map[string]string {

	facts := map[string]string{}

	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == '\n'
	})

	for _, field := range fields {
		key, value, found := strings.Cut(field, "=")
		if !found {
			continue
		}

		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		facts[key] = strings.TrimSpace(value)
	}

	return facts
}

func (a *Agent) heartbeat() {

	// A one-time random phase offset in [0, interval) so agents that booted
	// together (a fleet deploy, or all reconnecting after a controlplane restart)
	// do not all land on the same tick.
	time.Sleep(time.Duration(rand.Int63n(int64(heartbeatInterval))))

	for {
		message := &types.Message{
			Type:    types.MessageTypeHeartbeat,
			AgentId: a.id,
			Payload: map[string]interface{}{
				"name":  a.name,
				"token": a.token,
				"facts": collectFacts(),
			},
			Timestamp: time.Now(),
		}
		a.messageBus.PublishToControlplane(message)

		time.Sleep(heartbeatDelay())
	}
}

// heartbeatDelay is the wait before the next heartbeat: the base interval plus a
// random jitter in [0, heartbeatJitter), so the fleet stays spread out over time
// rather than realigning after a shared event.
func heartbeatDelay() time.Duration {
	return heartbeatInterval + time.Duration(rand.Int63n(int64(heartbeatJitter)))
}

func (a *Agent) handleMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeTask:
		a.executeTask(message)
	}
}

func (a *Agent) executeTask(message *types.Message) {

	slog.Info("executing task", slog.String("task_id", message.TaskId))

	// Ack before running so the controlplane can tell a task that started (and
	// may legitimately run long) from one that was never picked up.
	a.messageBus.PublishToControlplane(&types.Message{
		Type:      types.MessageTypeTaskAck,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	})

	result, structured, err := a.runTask(message)

	resultMessage := &types.Message{
		Type:      types.MessageTypeTaskResult,
		AgentId:   a.id,
		TaskId:    message.TaskId,
		Timestamp: time.Now(),
	}

	// The report and the failure travel together. A converge where nine
	// resources changed and one failed used to send only the error, so the whole
	// report ended up in the task's error field with `result` empty: the console
	// had a failure with no detail, and the detail with no home. Both are sent
	// now, and the structured report alongside them.
	payload := map[string]interface{}{}
	if result != "" {
		payload["result"] = result
	}
	if err != nil {
		payload["error"] = err.Error()
	}
	if structured != nil {
		payload["report"] = structured
	}
	resultMessage.Payload = payload

	a.messageBus.PublishToControlplane(resultMessage)
}

// runTask executes one task, returning its flat text, whatever structured
// result it produced (a converge report, a query's rows; a shell command has
// none), and any failure. The three are independent: a converge can fail *and*
// report.
//
// The structured half is `any` rather than a StateReport because a task type
// that answers a question carries a different shape from one that converges, and
// both ride the same field - which is what phase 13's `report` column was left
// open for.
func (a *Agent) runTask(message *types.Message) (string, any, error) {

	taskData, ok := message.Payload.(map[string]interface{})
	if !ok {
		return "", nil, fmt.Errorf("malformed task payload")
	}

	taskType, ok := taskData["task_type"].(string)
	if !ok {
		return "", nil, fmt.Errorf("task is missing a task_type")
	}

	payload, ok := taskData["payload"].(map[string]interface{})
	if !ok {
		return "", nil, fmt.Errorf("task is missing a payload")
	}

	switch taskType {
	case "ping":
		return "pong", nil, nil
	case "shell":
		command, ok := payload["command"].(string)
		if !ok {
			return "", nil, fmt.Errorf("shell task is missing a command")
		}
		text, err := a.runShellCommand(command)
		return text, nil, err
	case "file":
		text, err := applyFile(payload)
		return text, nil, err
	case "file_read":
		text, err := readFile(payload)
		return text, nil, err
	case "package":
		text, err := applyPackage(payload)
		return text, nil, err
	case "service":
		text, err := applyService(payload)
		return text, nil, err
	case "state":
		report, err := applyState(payload)
		return report.Text, &report, err
	case "query":
		// A structured query answers a question rather than taking an action, so
		// its data rides the same structured field a converge report does.
		text, result, err := runQuery(payload)
		if err != nil {
			return "", nil, err
		}
		return text, result, nil
	default:
		return "", nil, fmt.Errorf("unknown task type: %s", taskType)
	}
}

// runShellCommand backs the fleet `command` function. It runs under the same
// deadline as everything else the agent execs, which matters most here: this is
// the one exec a single operator mistake reaches every host with, and an
// unbounded one wedged every agent in the fleet at once.
func (a *Agent) runShellCommand(command string) (string, error) {

	output, err := runCommandOutput("sh", "-c", command)
	return string(output), err
}

// newLogger builds the JSON slog logger, taking the level from LOG_LEVEL
// (debug|info|warn|error, default info).
func newLogger(level string) *slog.Logger {
	var parsedLevel slog.Level
	if err := parsedLevel.UnmarshalText([]byte(level)); err != nil {
		parsedLevel = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsedLevel}))
}

func main() {

	slog.SetDefault(newLogger(os.Getenv("LOG_LEVEL")))

	// One-shot subcommands: converge a pushed state (the agentless applier) or
	// print facts, then exit without ever connecting to NATS.
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "apply":
			os.Exit(runApply(os.Args[2:]))
		case "facts":
			os.Exit(runFacts())
		case "version", "--version":
			os.Exit(runVersion(os.Args[2:]))
		}
	}

	hostname, _ := os.Hostname()

	// The agent ID defaults to the hostname so an agent keeps its identity:
	// and its desired state: across restarts.
	agentId := os.Getenv("AGENT_ID")
	if agentId == "" {
		agentId = hostname
	}

	agentName := os.Getenv("AGENT_NAME")
	if agentName == "" {
		agentName = hostname
	}

	natsURL := os.Getenv("NATS_URL")
	if natsURL == "" {
		natsURL = defaultNatsURL
	}

	agentToken := os.Getenv("AGENT_TOKEN")

	messageBus, err := messagebus.NewNamedMessageBus(natsURL, "konfig-agent "+agentName)
	if err != nil {
		slog.Error("connecting to nats failed", slog.Any("error", err))
		os.Exit(1)
	}
	defer messageBus.Close()

	// This agent's own identity: a keypair generated on first boot, exchanged
	// once for a credential of its own. Everything below presents that credential
	// rather than the organisation's enrolment token, which stops being usable as
	// this agent's credential the moment enrolment succeeds. Enrolment failing is
	// not fatal: the agent carries on with the configured token, exactly as it
	// behaved before identity existed.
	self := loadIdentity()
	self.enrol(messageBus, agentId, agentName, agentToken)
	token := self.token(agentToken)

	// The file source lets `source = "konfig://..."` resources fetch content by
	// hash from the controlplane over NATS request/reply, cached locally.
	activeFileSource = newFileSource(messageBus, token)

	// The beacon manager watches what the desired state configures and emits
	// beacon events to the controlplane.
	activeBeacons = newBeaconManager(messageBus, agentId, token)
	go activeBeacons.start()

	agent := NewAgent(agentId, agentName, token, messageBus)
	if err := agent.Start(); err != nil {
		slog.Error("running agent failed", slog.Any("error", err))
		os.Exit(1)
	}
}
