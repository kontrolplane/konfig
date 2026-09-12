package panics

import (
	"sync"
	"testing"
)

// The point of the package in one test: the goroutine dies, the process does
// not. Without Guard this whole test binary would be killed by the panic, so the
// assertion is simply that execution continues to reach it.
func TestGuardKeepsAPanicOffTheProcess(t *testing.T) {

	var wait sync.WaitGroup
	wait.Add(1)

	Go("a task that panics", func() {
		defer wait.Done()
		panic("the report was not the shape we expected")
	})

	wait.Wait()
}

// Guard is deferred unconditionally, so the overwhelming majority of its calls
// are on goroutines that returned normally. Those must not be logged as
// failures, and must not interfere with the return.
func TestGuardIsANoOpWhenNothingPanicked(t *testing.T) {

	finished := false

	func() {
		defer Guard("work that completes")
		finished = true
	}()

	if !finished {
		t.Error("the guarded function did not run to completion")
	}
}

// A panic after the guarded function has already done part of its work stops
// that goroutine at the panic and leaves everything before it intact - the
// recovery is not a rollback, and the surrounding code has to be written knowing
// that.
func TestGuardStopsTheGoroutineAtThePanic(t *testing.T) {

	steps := []string{}

	func() {
		defer Guard("partial work")
		steps = append(steps, "before")
		panic("stop here")
	}()

	if len(steps) != 1 || steps[0] != "before" {
		t.Errorf("steps = %v, want only the work that ran before the panic", steps)
	}
}

// A nil panic value still unwinds the stack, and recover() reports nil for it,
// so the guard must not treat "recovered nothing" and "recovered nil" as the
// same thing in a way that crashes on the second.
func TestGuardSurvivesANilPanic(t *testing.T) {

	var wait sync.WaitGroup
	wait.Add(1)

	Go("a nil panic", func() {
		defer wait.Done()
		panic(nil)
	})

	wait.Wait()
}
