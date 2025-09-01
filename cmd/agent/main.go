package main

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
)

type Agent struct {
	id   string
	name string
	mb   *messagebus.MessageBus
}

func NewAgent(id, name string, mb *messagebus.MessageBus) *Agent {
	return &Agent{
		id:   id,
		name: name,
		mb:   mb,
	}
}

func (a *Agent) Start() error {
	log.Printf("Starting agent %s", a.id)

	// Subscribe to controlplane messages
	err := a.mb.SubscribeAgent(a.id, a.handleMessage)
	if err != nil {
		return err
	}

	// Register with controlplane
	a.register()

	// Start heartbeat
	go a.heartbeat()

	// Keep running
	select {}
}

func (a *Agent) register() {
	message := &types.Message{
		Type:    "register",
		AgentID: a.id,
		Payload: map[string]interface{}{
			"name": a.name,
		},
		Timestamp: time.Now(),
	}

	a.mb.PublishToControlplane(message)
}

func (a *Agent) heartbeat() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()

	for range ticker.C {
		message := &types.Message{
			Type:      "heartbeat",
			AgentID:   a.id,
			Timestamp: time.Now(),
		}
		a.mb.PublishToControlplane(message)
	}
}

func (a *Agent) handleMessage(message *types.Message) {
	switch message.Type {
	case "task":
		a.executeTask(message)
	}
}

func (a *Agent) executeTask(message *types.Message) {
	taskData := message.Payload.(map[string]interface{})
	taskType := taskData["task_type"].(string)
	payload := taskData["payload"].(map[string]interface{})

	log.Printf("Executing task %s", message.TaskID)

	var result string
	var err error

	switch taskType {
	case "shell":
		result, err = a.runShellCommand(payload["command"].(string))
	default:
		err = fmt.Errorf("unknown task type: %s", taskType)
	}

	resultMessage := &types.Message{
		Type:      "task_result",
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

	a.mb.PublishToControlplane(resultMessage)
}

func (a *Agent) runShellCommand(command string) (string, error) {
	cmd := exec.Command("sh", "-c", command)
	output, err := cmd.CombinedOutput()
	return string(output), err
}

func main() {
	agentID := os.Getenv("AGENT_ID")
	if agentID == "" {
		agentID = uuid.New().String()
	}

	agentName := os.Getenv("AGENT_NAME")
	if agentName == "" {
		hostname, _ := os.Hostname()
		agentName = hostname
	}

	mb, err := messagebus.NewMessageBus("nats://localhost:4222")
	if err != nil {
		log.Fatalf("Failed to connect to NATS: %v", err)
	}
	defer mb.Close()

	agent := NewAgent(agentID, agentName, mb)
	log.Fatal(agent.Start())
}
