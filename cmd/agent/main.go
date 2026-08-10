package main

import (
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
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

	log.Printf("Starting agent %s", a.id)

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
		AgentID: a.id,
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
	output, err := exec.Command("uname", "-r").Output()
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

	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()

	for range ticker.C {
		message := &types.Message{
			Type:    types.MessageTypeHeartbeat,
			AgentID: a.id,
			Payload: map[string]interface{}{
				"name":  a.name,
				"token": a.token,
				"facts": collectFacts(),
			},
			Timestamp: time.Now(),
		}
		a.messageBus.PublishToControlplane(message)
	}
}

func (a *Agent) handleMessage(message *types.Message) {
	switch message.Type {
	case types.MessageTypeTask:
		a.executeTask(message)
	}
}

func (a *Agent) executeTask(message *types.Message) {

	log.Printf("Executing task %s", message.TaskID)

	// Ack before running so the controlplane can tell a task that started (and
	// may legitimately run long) from one that was never picked up.
	a.messageBus.PublishToControlplane(&types.Message{
		Type:      types.MessageTypeTaskAck,
		AgentID:   a.id,
		TaskID:    message.TaskID,
		Timestamp: time.Now(),
	})

	result, err := a.runTask(message)

	resultMessage := &types.Message{
		Type:      types.MessageTypeTaskResult,
		AgentID:   a.id,
		TaskID:    message.TaskID,
		Timestamp: time.Now(),
	}

	if err != nil {
		resultMessage.Payload = map[string]interface{}{
			"error": err.Error(),
		}
	} else {
		resultMessage.Payload = map[string]interface{}{
			"result": result,
		}
	}

	a.messageBus.PublishToControlplane(resultMessage)
}

func (a *Agent) runTask(message *types.Message) (string, error) {

	taskData, ok := message.Payload.(map[string]interface{})
	if !ok {
		return "", fmt.Errorf("malformed task payload")
	}

	taskType, ok := taskData["task_type"].(string)
	if !ok {
		return "", fmt.Errorf("task is missing a task_type")
	}

	payload, ok := taskData["payload"].(map[string]interface{})
	if !ok {
		return "", fmt.Errorf("task is missing a payload")
	}

	switch taskType {
	case "ping":
		return "pong", nil
	case "shell":
		command, ok := payload["command"].(string)
		if !ok {
			return "", fmt.Errorf("shell task is missing a command")
		}
		return a.runShellCommand(command)
	case "file":
		return applyFile(payload)
	case "file_read":
		return readFile(payload)
	case "package":
		return applyPackage(payload)
	case "service":
		return applyService(payload)
	case "state":
		return applyState(payload)
	default:
		return "", fmt.Errorf("unknown task type: %s", taskType)
	}
}

func (a *Agent) runShellCommand(command string) (string, error) {

	shellCommand := exec.Command("sh", "-c", command)

	output, err := shellCommand.CombinedOutput()
	return string(output), err
}

func main() {

	// One-shot subcommands: converge a pushed state (the agentless applier) or
	// print facts, then exit without ever connecting to NATS.
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "apply":
			os.Exit(runApply(os.Args[2:]))
		case "facts":
			os.Exit(runFacts())
		}
	}

	hostname, _ := os.Hostname()

	// The agent ID defaults to the hostname so an agent keeps its identity:
	// and its desired state: across restarts.
	agentID := os.Getenv("AGENT_ID")
	if agentID == "" {
		agentID = hostname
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

	messageBus, err := messagebus.NewMessageBus(natsURL)
	if err != nil {
		log.Fatalf("Failed to connect to NATS: %v", err)
	}
	defer messageBus.Close()

	// The file source lets `source = "konfig://..."` resources fetch content by
	// hash from the controlplane over NATS request/reply, cached locally.
	activeFileSource = newFileSource(messageBus, agentToken)

	// The beacon manager watches what the desired state configures and emits
	// beacon events to the controlplane.
	activeBeacons = newBeaconManager(messageBus, agentID, agentToken)
	go activeBeacons.start()

	agent := NewAgent(agentID, agentName, agentToken, messageBus)
	log.Fatal(agent.Start())
}
