package queries

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Schedules are the fleet acting without anyone present, and TouchScheduleLastRun
// is what stops two controlplanes (or the overlap of a rolling restart) both
// deciding the same schedule is due. The claim is the write: whichever process
// updates the row is the one that fires, and the loser finds nothing to update.

func TestScheduleRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_schedule_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine,
		Name:           "nightly_converge",
		Cron:           "0 3 * * *",
		Kind:           types.ScheduleKindRun,
		Target: types.ScheduleTarget{
			Selector: webSelector(),
			Function: "converge",
			Args:     map[string]interface{}{"test": false},
			Batch:    "25%",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	schedule, err := GetSchedule(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.Name != "nightly_converge" || schedule.Cron != "0 3 * * *" || schedule.Kind != types.ScheduleKindRun {
		t.Errorf("schedule = %+v, want the one that was created", schedule)
	}
	if schedule.Target.Function != "converge" || schedule.Target.Batch != "25%" {
		t.Errorf("target = %+v, want what the schedule fires", schedule.Target)
	}
	if len(schedule.Target.Selector.Requirements) != 2 {
		t.Errorf("the target selector lost its requirements: %+v", schedule.Target.Selector)
	}
	if schedule.LastRunAt != nil {
		t.Errorf("a schedule that has never fired reports a last run at %v", schedule.LastRunAt)
	}
}

// last_run_at is nullable and "never fired" is a distinct answer from "fired at
// the zero time": the console shows one as a dash and the other as the year 1,
// and the claim below treats a NULL as always claimable.
func TestScheduleThatHasNeverRunReportsNoLastRun(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_schedule_null_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine, Name: "hourly", Cron: "0 * * * *", Kind: types.ScheduleKindRun,
	})
	if err != nil {
		t.Fatal(err)
	}

	schedule, err := GetSchedule(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.LastRunAt != nil {
		t.Error("a NULL last_run_at came back as a time: 'never' and 'the zero time' are different answers")
	}
	if schedule.Target.Function != "" || len(schedule.Target.Selector.Requirements) != 0 {
		t.Errorf("an empty target came back with contents: %+v", schedule.Target)
	}
}

// The claim, which is the dedup. Reading a schedule, deciding it is due and then
// writing the fire time is a read-then-write that two sweeps can both pass, so
// the write itself has to be the claim: exactly one of them updates a row, and
// only that one fires.
//
// The window matches the sweep's own dedup - a schedule touched within it is
// already claimed for this minute - so a claim well after the window is a fresh
// tick and succeeds again.
func TestTouchScheduleLastRunClaimsOnce(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_schedule_claim_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine, Name: "nightly", Cron: "0 3 * * *", Kind: types.ScheduleKindRun,
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()

	claimed, err := TouchScheduleLastRun(t.Context(), db, id, now)
	if err != nil {
		t.Fatal(err)
	}
	if !claimed {
		t.Fatal("the first sweep could not claim a schedule that has never fired")
	}

	claimed, err = TouchScheduleLastRun(t.Context(), db, id, now)
	if err != nil {
		t.Fatal(err)
	}
	if claimed {
		t.Error("a second sweep claimed a schedule already claimed for this minute: the job fires twice across a rolling restart")
	}

	// A tick well past the claim window is a new firing, not a duplicate. Without
	// this the first claim would suppress the schedule forever.
	later := now.Add(10 * time.Minute)
	if claimed, err = TouchScheduleLastRun(t.Context(), db, id, later); err != nil {
		t.Fatal(err)
	}
	if !claimed {
		t.Error("a sweep long after the claim window could not fire the schedule again")
	}

	schedule, err := GetSchedule(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.LastRunAt == nil {
		t.Fatal("the claim did not record when the schedule fired")
	}
	if schedule.LastRunAt.Sub(later).Abs() > time.Second {
		t.Errorf("last run = %v, want the moment of the successful claim (%v)", schedule.LastRunAt, later)
	}
}

// Claiming a schedule that is not there is a refusal, not a fire. A sweep holding
// a schedule deleted since it read the list must not dispatch anything.
func TestTouchScheduleLastRunRefusesAMissingSchedule(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_schedule_claim_missing_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine, Name: "nightly", Cron: "0 3 * * *", Kind: types.ScheduleKindRun,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteSchedule(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}

	claimed, err := TouchScheduleLastRun(t.Context(), db, id, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if claimed {
		t.Error("a deleted schedule was claimed: a sweep would dispatch a job for a schedule the operator removed")
	}
}

func TestScheduleIsScopedToItsOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_schedule_scope_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine, Name: "nightly", Cron: "0 3 * * *", Kind: types.ScheduleKindRun,
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := GetSchedule(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation read a schedule")
	}
	if err := UpdateSchedule(t.Context(), db, id, theirs, UpdateScheduleParams{Name: "hijacked", Cron: "* * * * *", Kind: types.ScheduleKindRun}); err == nil {
		t.Error("another organisation updated a schedule")
	}
	if err := DeleteSchedule(t.Context(), db, id, theirs); err == nil {
		t.Error("another organisation deleted a schedule")
	}

	schedule, err := GetSchedule(t.Context(), db, id, mine)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.Name != "nightly" || schedule.Cron != "0 3 * * *" {
		t.Errorf("the schedule was changed anyway: %+v", schedule)
	}

	if _, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: theirs, Name: "theirs", Cron: "0 4 * * *", Kind: types.ScheduleKindRun,
	}); err != nil {
		t.Fatal(err)
	}

	schedules, err := ListSchedules(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(schedules) != 1 || schedules[0].Name != "nightly" {
		t.Errorf("listed %+v, want only this organisation's schedule", schedules)
	}
}

// The scheduler loop reads every organisation's schedules, deliberately
// unscoped: it is the controlplane's own sweep and has no organisation of its
// own. Each schedule carries one, so the dispatch that follows is scoped there.
func TestListAllSchedulesCoversEveryOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_schedule_all_test")

	all, err := ListAllSchedules(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if all == nil {
		t.Fatal("nil rather than an empty slice: the scheduler ranges over this every tick")
	}
	if len(all) != 0 {
		t.Fatalf("a fresh deployment has %d schedules", len(all))
	}

	for _, args := range []CreateScheduleParams{
		{OrganisationId: mine, Name: "ours", Cron: "0 3 * * *", Kind: types.ScheduleKindRun},
		{OrganisationId: theirs, Name: "theirs", Cron: "0 4 * * *", Kind: types.ScheduleKindOrchestration},
	} {
		if _, err := CreateSchedule(t.Context(), db, args); err != nil {
			t.Fatal(err)
		}
	}

	if all, err = ListAllSchedules(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Errorf("the scheduler sees %d schedules, want both organisations'", len(all))
	}
}

// Updating or deleting something that is not there is an error, so the console
// cannot report a schedule change that never happened.
func TestScheduleReportsNotFound(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_schedule_missing_test")

	id, err := CreateSchedule(t.Context(), db, CreateScheduleParams{
		OrganisationId: mine, Name: "nightly", Cron: "0 3 * * *", Kind: types.ScheduleKindRun,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := DeleteSchedule(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}

	if _, err := GetSchedule(t.Context(), db, id, mine); err == nil {
		t.Error("a deleted schedule still reads")
	}
	if err := UpdateSchedule(t.Context(), db, id, mine, UpdateScheduleParams{Name: "x", Cron: "* * * * *", Kind: types.ScheduleKindRun}); err == nil {
		t.Error("updating a deleted schedule reported success")
	}
	if err := DeleteSchedule(t.Context(), db, id, mine); err == nil {
		t.Error("deleting a schedule twice reported success the second time")
	}
}

// One name per organisation. A job's trigger records "schedule nightly", so two
// schedules of that name would make the audit trail unable to say which fired.
func TestScheduleNamesAreUniquePerOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_schedule_unique_test")

	args := CreateScheduleParams{OrganisationId: mine, Name: "nightly", Cron: "0 3 * * *", Kind: types.ScheduleKindRun}
	if _, err := CreateSchedule(t.Context(), db, args); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateSchedule(t.Context(), db, args); err == nil {
		t.Error("the same schedule name was accepted twice in one organisation")
	}

	args.OrganisationId = theirs
	if _, err := CreateSchedule(t.Context(), db, args); err != nil {
		t.Errorf("another organisation could not use the same name: %v", err)
	}
}
