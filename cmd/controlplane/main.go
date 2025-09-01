package main

import (
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
)

type Controlplane struct {
	storage *storage.Storage
	mb      *messagebus.MessageBus
}

func NewControlplane(storage *storage.Storage, mb *messagebus.MessageBus) *Controlplane {
	return &Controlplane{
		storage: storage,
		mb:      mb,
	}
}

func (cp *Controlplane) Start() error {

	err := cp.mb.SubscribeControlplane(cp.handleAgentMessage)
	if err != nil {
		return err
	}

	router := mux.NewRouter()
	router.HandleFunc("/agents", cp.listAgents).Methods("GET")
	router.HandleFunc("/agents/{id}/tasks", cp.createTask).Methods("POST")
	router.HandleFunc("/tasks/{id}", cp.getTask).Methods("GET")

	log.Println("Controlplane starting on :8080")
	return http.ListenAndServe(":8080", router)
}

func (cp *Controlplane) handleAgentMessage(message *types.Message) {
	switch message.Type {
	case string(types.MessageTypeHeartbeat):
		cp.handleHeartbeat(message)
	case string(types.MessageTypeRegister):
		cp.handleAgentRegistration(message)
	case string(types.MessageTypeTaskResult):
		cp.handleTaskResult(message)
	}
}

func (cp *Controlplane) handleAgentRegistration(message *types.Message) {
	payload := message.Payload.(map[string]interface{})

	agent := &types.Agent{
		ID:       message.AgentID,
		Name:     payload["name"].(string),
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now(),
	}

	cp.storage.CreateAgent(agent)
	log.Printf("Agent %s registered", agent.ID)
}

func (cp *Controlplane) handleHeartbeat(message *types.Message) {
	cp.storage.UpdateAgentStatus(message.AgentID, types.AgentStatusOnline)
}

func (cp *Controlplane) handleTaskResult(message *types.Message) {
	payload := message.Payload.(map[string]interface{})

	task, err := cp.storage.GetTask(message.TaskID)
	if err != nil {
		log.Printf("Task not found: %s", message.TaskID)
		return
	}

	if errorMsg, hasError := payload["error"].(string); hasError {
		task.Status = types.TaskStatusFailed
		task.Error = errorMsg
	} else {
		task.Status = types.TaskStatusCompleted
		if result, ok := payload["result"].(string); ok {
			task.Result = result
		}
	}

	cp.storage.UpdateTask(task)
}

func (cp *Controlplane) listAgents(w http.ResponseWriter, r *http.Request) {
	agents := cp.storage.ListAgents()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(agents)
}

func (cp *Controlplane) createTask(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	agentID := vars["id"]

	var request struct {
		TaskType string                 `json:"task_type"`
		Payload  map[string]interface{} `json:"payload"`
	}

	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	task := &types.Task{
		ID:       uuid.New().String(),
		AgentID:  agentID,
		TaskType: request.TaskType,
		Payload:  request.Payload,
		Status:   types.TaskStatusPending,
	}

	cp.storage.CreateTask(task)

	message := &types.Message{
		Type:      "task",
		AgentID:   agentID,
		TaskID:    task.ID,
		Payload:   task,
		Timestamp: time.Now(),
	}

	cp.mb.PublishToAgent(agentID, message)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(task)
}

func (cp *Controlplane) getTask(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	taskID := vars["id"]

	task, err := cp.storage.GetTask(taskID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(task)
}

func main() {
	storage := storage.NewStorage()

	mb, err := messagebus.NewMessageBus("nats://localhost:4222")
	if err != nil {
		log.Fatalf("Failed to connect to NATS: %v", err)
	}
	defer mb.Close()

	cp := NewControlplane(storage, mb)
	log.Fatal(cp.Start())
}
