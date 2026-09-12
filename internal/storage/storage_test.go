package storage

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestFailStaleTasks checks the sweep covers a task dispatched but never acked
// by the agent, as well as one that was.
func TestFailStaleTasks(t *testing.T) {

	store := NewFake()

	stale := &types.Task{
		Id:        "stale",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	staleDispatched := &types.Task{
		Id:        "stale-dispatched",
		Status:    types.TaskStatusPending,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	fresh := &types.Task{
		Id:        "fresh",
		Status:    types.TaskStatusRunning,
		CreatedAt: time.Now(),
	}
	done := &types.Task{
		Id:        "done",
		Status:    types.TaskStatusCompleted,
		CreatedAt: time.Now().Add(-10 * time.Minute),
	}
	store.CreateTask(t.Context(), stale)
	store.CreateTask(t.Context(), staleDispatched)
	store.CreateTask(t.Context(), fresh)
	store.CreateTask(t.Context(), done)

	cutoff := time.Now().Add(-5 * time.Minute)

	failed, err := store.FailStaleTasks(t.Context(), cutoff, "timed out")
	if err != nil {
		t.Fatalf("FailStaleTasks: %v", err)
	}
	if failed != 2 {
		t.Fatalf("failed count = %d, want 2", failed)
	}

	staleTask, _ := store.GetTask(t.Context(), "stale")
	if staleTask.Status != types.TaskStatusFailed || staleTask.Error != "timed out" {
		t.Errorf("stale task = %+v, want failed with reason", staleTask)
	}

	staleDispatchedTask, _ := store.GetTask(t.Context(), "stale-dispatched")
	if staleDispatchedTask.Status != types.TaskStatusFailed {
		t.Errorf("stale dispatched task status = %s, want failed", staleDispatchedTask.Status)
	}

	freshTask, _ := store.GetTask(t.Context(), "fresh")
	if freshTask.Status != types.TaskStatusRunning {
		t.Errorf("fresh task status = %s, want still running", freshTask.Status)
	}

	doneTask, _ := store.GetTask(t.Context(), "done")
	if doneTask.Status != types.TaskStatusCompleted {
		t.Errorf("completed task must not be touched, got %s", doneTask.Status)
	}
}

func TestMarkStaleAgentsOffline(t *testing.T) {

	store := NewFake()

	stale := &types.Agent{
		Id:       "stale",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now().Add(-time.Minute),
	}
	fresh := &types.Agent{
		Id:       "fresh",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now(),
	}
	store.CreateAgent(t.Context(), stale)
	store.CreateAgent(t.Context(), fresh)

	cutoff := time.Now().Add(-30 * time.Second)
	store.MarkStaleAgentsOffline(t.Context(), cutoff)

	staleAgent, err := store.GetAgent(t.Context(), "stale")
	if err != nil {
		t.Fatalf("stale agent not found: %v", err)
	}
	if staleAgent.Status != types.AgentStatusOffline {
		t.Errorf("stale agent status = %s, want %s", staleAgent.Status, types.AgentStatusOffline)
	}

	freshAgent, err := store.GetAgent(t.Context(), "fresh")
	if err != nil {
		t.Fatalf("fresh agent not found: %v", err)
	}
	if freshAgent.Status != types.AgentStatusOnline {
		t.Errorf("fresh agent status = %s, want %s", freshAgent.Status, types.AgentStatusOnline)
	}
}
