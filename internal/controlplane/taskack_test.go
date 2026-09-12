package controlplane

import (
	"testing"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// An ack flips a dispatched (pending) task to running, and never downgrades a
// task whose result already arrived.
func TestHandleTaskAck(t *testing.T) {

	store := storage.NewFake()
	cp := NewControlplane(store, nil)

	store.CreateTask(t.Context(), &types.Task{Id: "dispatched", Status: types.TaskStatusPending})
	store.CreateTask(t.Context(), &types.Task{Id: "done", Status: types.TaskStatusCompleted, Result: "pong"})

	cp.handleTaskAck(t.Context(), &types.Message{Type: types.MessageTypeTaskAck, TaskId: "dispatched"})
	cp.handleTaskAck(t.Context(), &types.Message{Type: types.MessageTypeTaskAck, TaskId: "done"})
	cp.handleTaskAck(t.Context(), &types.Message{Type: types.MessageTypeTaskAck, TaskId: "unknown"})

	dispatched, _ := store.GetTask(t.Context(), "dispatched")
	if dispatched.Status != types.TaskStatusRunning {
		t.Errorf("acked task status = %s, want running", dispatched.Status)
	}

	done, _ := store.GetTask(t.Context(), "done")
	if done.Status != types.TaskStatusCompleted {
		t.Errorf("completed task status = %s, want completed (ack must not downgrade)", done.Status)
	}
}
