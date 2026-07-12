package storage

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestFailStaleTasks(t *testing.T) {

	store := NewMemory()

	stale := &types.Task{
		ID:        "stale",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	// Dispatched but never acked by the agent: must be swept too.
	staleDispatched := &types.Task{
		ID:        "stale-dispatched",
		Status:    types.TaskStatusPending,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	fresh := &types.Task{
		ID:        "fresh",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	done := &types.Task{
		ID:        "done",
		Status:    types.TaskStatusCompleted,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	store.CreateTask(stale)
	store.CreateTask(staleDispatched)
	store.CreateTask(fresh)
	store.CreateTask(done)

	cutoff := time.Now().Add(-5 * time.Minute)

	failed, err := store.FailStaleTasks(cutoff, "timed out")
	if err != nil {
		t.Fatalf("FailStaleTasks: %v", err)
	}
	if failed != 2 {
		t.Fatalf("failed count = %d, want 2", failed)
	}

	staleTask, _ := store.GetTask("stale")
	if staleTask.Status != types.TaskStatusFailed || staleTask.Error != "timed out" {
		t.Errorf("stale task = %+v, want failed with reason", staleTask)
	}

	staleDispatchedTask, _ := store.GetTask("stale-dispatched")
	if staleDispatchedTask.Status != types.TaskStatusFailed {
		t.Errorf("stale dispatched task status = %s, want failed", staleDispatchedTask.Status)
	}

	freshTask, _ := store.GetTask("fresh")
	if freshTask.Status != types.TaskStatusRunning {
		t.Errorf("fresh task status = %s, want still running", freshTask.Status)
	}

	doneTask, _ := store.GetTask("done")
	if doneTask.Status != types.TaskStatusCompleted {
		t.Errorf("completed task must not be touched, got %s", doneTask.Status)
	}
}

func TestMarkStaleAgentsOffline(t *testing.T) {

	store := NewMemory()

	stale := &types.Agent{
		ID:       "stale",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now().Add(-time.Minute),
	}
	fresh := &types.Agent{
		ID:       "fresh",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now(),
	}
	store.CreateAgent(stale)
	store.CreateAgent(fresh)

	cutoff := time.Now().Add(-30 * time.Second)
	store.MarkStaleAgentsOffline(cutoff)

	staleAgent, err := store.GetAgent("stale")
	if err != nil {
		t.Fatalf("stale agent not found: %v", err)
	}
	if staleAgent.Status != types.AgentStatusOffline {
		t.Errorf("stale agent status = %s, want %s", staleAgent.Status, types.AgentStatusOffline)
	}

	freshAgent, err := store.GetAgent("fresh")
	if err != nil {
		t.Fatalf("fresh agent not found: %v", err)
	}
	if freshAgent.Status != types.AgentStatusOnline {
		t.Errorf("fresh agent status = %s, want %s", freshAgent.Status, types.AgentStatusOnline)
	}
}
