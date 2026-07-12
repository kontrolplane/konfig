package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// orderNodes is the piece we can test without touching the real filesystem or
// package/service managers: it must honour requisites and reject cycles.
func TestOrderNodesHonoursRequire(t *testing.T) {

	nodes := []*stateNode{
		{id: "service.nginx", require: []string{"file.conf"}},
		{id: "file.conf", require: []string{"package.nginx"}},
		{id: "package.nginx"},
	}

	ordered, err := orderNodes(nodes)
	if err != nil {
		t.Fatalf("orderNodes: %v", err)
	}

	position := map[string]int{}
	for index, node := range ordered {
		position[node.id] = index
	}

	if !(position["package.nginx"] < position["file.conf"] && position["file.conf"] < position["service.nginx"]) {
		order := []string{}
		for _, node := range ordered {
			order = append(order, node.id)
		}
		t.Errorf("wrong order: %v", order)
	}
}

func TestOrderNodesUnknownRequisite(t *testing.T) {

	nodes := []*stateNode{
		{id: "service.nginx", require: []string{"file.missing"}},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("expected an error for an unknown requisite")
	}
}

func TestOrderNodesCycle(t *testing.T) {

	nodes := []*stateNode{
		{id: "a.one", require: []string{"a.two"}},
		{id: "a.two", require: []string{"a.one"}},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("expected a cycle error")
	}
}

// runState with test=true must not touch the system: a file resource pointing
// at an unwritable path still reports (would change) rather than erroring,
// because test mode skips the write.
func TestRunStateTestModeDoesNotWrite(t *testing.T) {

	desired := types.DesiredState{
		Files: []types.File{
			{Name: "probe", Path: "/proc/cannot-write-here", Content: "x"},
		},
	}

	report, err := runState(desired, true)
	if err != nil {
		t.Fatalf("test-mode run should not fail: %v", err)
	}
	if !strings.Contains(report, "would change") {
		t.Errorf("report = %q, want it to mention 'would change'", report)
	}
}

// A "fast" re-dispatch of a state that already converged clean skips the check
// pass entirely, so out-of-band drift is NOT corrected there — a normal (never
// fast) converge, like the periodic drift check, still catches it.
func TestApplyStateFastPathSkipsUnchangedState(t *testing.T) {

	cleanStateHash.set("") // isolate from any prior test in this package

	dir := filepath.Join(t.TempDir(), "managed")
	desired := types.DesiredState{
		Files: []types.File{{Name: "d", Path: dir, Ensure: "directory"}},
	}

	// First converge (not fast) creates the directory and caches its hash.
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatalf("first converge: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("directory was not created: %v", err)
	}

	// Something removes the directory out of band.
	os.RemoveAll(dir)

	// A fast re-dispatch of the identical state skips the check pass.
	report, err := applyState(map[string]interface{}{"state": desired, "fast": true})
	if err != nil {
		t.Fatalf("fast converge: %v", err)
	}
	if !strings.Contains(report, "no-op") {
		t.Errorf("fast converge report = %q, want a no-op", report)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Error("fast path should have skipped, but the directory was recreated")
	}

	// A normal converge (fast=false, as the drift check runs) catches the drift.
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatalf("drift converge: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Errorf("non-fast converge should have recreated the directory: %v", err)
	}
}

// benchState is a desired state of n already-satisfied plain files: converging
// it is a no-op, so a full pass pays the check cost (stat + read per file) for
// nothing — exactly what the fast path exists to skip.
func benchState(dir string, n int) types.DesiredState {
	files := make([]types.File, n)
	for i := range files {
		name := fmt.Sprintf("f%d", i)
		files[i] = types.File{Name: name, Path: filepath.Join(dir, name), Content: "managed"}
	}
	return types.DesiredState{Files: files}
}

// BenchmarkNoOpConvergeFullPass measures the cost of a no-op converge that still
// runs the full check pass: the baseline the fast path improves on.
func BenchmarkNoOpConvergeFullPass(b *testing.B) {
	desired := benchState(b.TempDir(), 20)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(map[string]interface{}{"state": desired})
	}
}

// BenchmarkNoOpConvergeFastPath measures the same no-op converge on the fast
// path: a hash compare, no filesystem work.
func BenchmarkNoOpConvergeFastPath(b *testing.B) {
	cleanStateHash.set("")
	desired := benchState(b.TempDir(), 20)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(map[string]interface{}{"state": desired, "fast": true})
	}
}
