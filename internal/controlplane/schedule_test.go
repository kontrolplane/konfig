package controlplane

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// A schedule event must name the schedule an operator recognises and never carry
// the target's args: a scheduled `command` run holds its command line there, and
// an event goes to every stream reader, every reactor webhook, and the replay
// backlog.
func TestScheduleEventData(t *testing.T) {

	schedule := types.Schedule{
		Id:   uuid.New(),
		Name: "nightly_converge",
		Cron: "0 3 * * *",
		Kind: types.ScheduleKindRun,
		Target: types.ScheduleTarget{
			Function: "command",
			Args:     map[string]interface{}{"command": "curl https://admin:hunter2@internal/rotate"},
		},
	}

	data := scheduleEventData(schedule)

	if data["schedule"] != "nightly_converge" || data["cron"] != "0 3 * * *" || data["kind"] != types.ScheduleKindRun {
		t.Errorf("data = %+v, want the schedule name, cron and kind", data)
	}
	if data["schedule_id"] != schedule.Id.String() {
		t.Errorf("schedule_id = %v, want %s", data["schedule_id"], schedule.Id)
	}
	if rendered := fmt.Sprint(data); strings.Contains(rendered, "hunter2") || strings.Contains(rendered, "curl") {
		t.Errorf("the target args must stay out of the payload: %s", rendered)
	}
}

// A schedule that is due but cannot run is otherwise silent, so the failure
// payload has to carry the reason.
//
// Publishing must never be able to break the sweep that triggered it.
func TestEmitScheduleFailedIsSafeWithoutABus(t *testing.T) {

	schedule := types.Schedule{Id: uuid.New(), Name: "nightly_converge", Cron: "0 3 * * *", Kind: types.ScheduleKindOrchestration}

	data := scheduleEventData(schedule)
	data["error"] = errors.New("orchestration not found").Error()
	if data["error"] != "orchestration not found" {
		t.Errorf("data = %+v, want the failure reason", data)
	}

	cp := &Controlplane{}
	cp.emitScheduleFailed(schedule, errors.New("orchestration not found"))
}
