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

	store.CreateTask(&types.Task{Id: "dispatched", Status: types.TaskStatusPending})
	store.CreateTask(&types.Task{Id: "done", Status: types.TaskStatusCompleted, Result: "pong"})

	cp.handleTaskAck(&types.Message{Type: types.MessageTypeTaskAck, TaskId: "dispatched"})
	cp.handleTaskAck(&types.Message{Type: types.MessageTypeTaskAck, TaskId: "done"})
	cp.handleTaskAck(&types.Message{Type: types.MessageTypeTaskAck, TaskId: "unknown"}) // must not panic

	dispatched, _ := store.GetTask("dispatched")
	if dispatched.Status != types.TaskStatusRunning {
		t.Errorf("acked task status = %s, want running", dispatched.Status)
	}

	done, _ := store.GetTask("done")
	if done.Status != types.TaskStatusCompleted {
		t.Errorf("completed task status = %s, want completed (ack must not downgrade)", done.Status)
	}
}
