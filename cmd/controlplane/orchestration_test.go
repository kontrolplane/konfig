package main

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestOrderSteps(t *testing.T) {

	// restart-web requires migrate-db, so migrate-db must come first even though
	// it is declared second.
	steps := []types.Step{
		{Name: "restart-web", Require: []string{"migrate-db"}},
		{Name: "migrate-db"},
	}

	ordered, err := orderSteps(steps)
	if err != nil {
		t.Fatalf("orderSteps: %v", err)
	}
	if len(ordered) != 2 || ordered[0].Name != "migrate-db" || ordered[1].Name != "restart-web" {
		t.Errorf("order = [%s, %s], want [migrate-db, restart-web]", ordered[0].Name, ordered[1].Name)
	}
}

func TestOrderStepsCycle(t *testing.T) {

	cyclic := []types.Step{
		{Name: "a", Require: []string{"b"}},
		{Name: "b", Require: []string{"a"}},
	}

	if _, err := orderSteps(cyclic); err == nil {
		t.Error("orderSteps accepted a requisite cycle, want an error")
	}
}

func TestFirstUnsatisfied(t *testing.T) {

	byName := map[string]*types.StepResult{
		"a": {Status: types.StepStatusSucceeded},
		"b": {Status: types.StepStatusFailed},
	}

	if got := firstUnsatisfied([]string{"a"}, byName); got != "" {
		t.Errorf("a succeeded, want satisfied, got %q", got)
	}
	if got := firstUnsatisfied([]string{"a", "b"}, byName); got != "b" {
		t.Errorf("b failed, want b unsatisfied, got %q", got)
	}
	if got := firstUnsatisfied([]string{"missing"}, byName); got != "missing" {
		t.Errorf("unknown requisite must be unsatisfied, got %q", got)
	}
}
