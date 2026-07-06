package main

import (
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
