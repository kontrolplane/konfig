package controlplane

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/pkg/cron"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	// scheduleCheckInterval is how often the scheduler sweeps for due schedules.
	scheduleCheckInterval = 30 * time.Second
	// scheduleDedupeWindow keeps a schedule from firing twice for the same
	// minute (the sweep runs more than once per minute) while still allowing an
	// every-minute schedule to fire each minute. It must sit between the sweep
	// interval and one minute. Dedup uses last_run_at, so it survives a restart.
	scheduleDedupeWindow = 45 * time.Second
)

// watchSchedules fires each schedule whose cron expression matches the current
// minute. Cron matching uses the controlplane's local time.
//
// Which zone that is gets logged once, on the first sweep, because it is a fleet
// decision nobody makes explicitly and nothing else reveals. A cron expression
// has no timezone - konfig has no per-schedule field for one - so "0 3 * * *"
// means three in the morning wherever this process thinks it is standing. In a
// container that is UTC unless TZ is set *and* a zone database is present. The
// image had neither, so `time.LoadLocation` failed and Go fell back to UTC in
// silence - which is how an operator in Amsterdam gets a 04:00 patch window in
// winter and 05:00 in summer with no line of output saying so. cmd/controlplane
// now embeds the database so TZ resolves on any base image; this line is what
// makes the answer visible either way, and the honest fix - a `timezone` on the
// schedule itself - is still owed, because one process-wide clock cannot serve
// two organisations in two countries.
//
// An unparseable cron is logged rather than published as a schedule.failed
// event: it never matches, so it would repeat on every sweep for as long as the
// manifest is broken, and validation is the place that catches it. The fire time
// is recorded before dispatching, so a concurrent sweep or a restart does not
// fire the same occurrence twice, and stored in UTC to match the rest of the
// schema's TIMESTAMP columns - otherwise the read-back skews by the host offset
// and dedup misfires. The write is the claim: whoever updates the row fires and
// everyone else steps aside, without which two sweeps overlapping a restart
// could both read a due schedule and both dispatch it.
func (cp *Controlplane) watchSchedules(ctx context.Context) {

	ticker := time.NewTicker(scheduleCheckInterval)
	defer ticker.Stop()

	zone, offset := time.Now().Zone()
	slog.Info("schedule watcher starting",
		slog.String("timezone", zone),
		slog.String("utc_offset", fmt.Sprintf("%+03d:%02d", offset/3600, (offset%3600)/60)),
		slog.String("note", "cron expressions are matched against this clock"))

	for {
		select {
		case <-cp.stop:
			return
		case <-ticker.C:
		}

		now := time.Now()

		schedules, err := queries.ListAllSchedules(ctx, cp.authDB)
		if err != nil {
			slog.Error("schedule sweep failed", slog.Any("error", err))
			continue
		}

		for _, schedule := range schedules {
			parsed, err := cron.Parse(schedule.Cron)
			if err != nil {
				slog.Error("schedule has an invalid cron", slog.String("schedule", schedule.Name), slog.String("cron", schedule.Cron), slog.Any("error", err))
				continue
			}
			if !parsed.Match(now) {
				continue
			}
			if schedule.LastRunAt != nil && now.Sub(*schedule.LastRunAt) < scheduleDedupeWindow {
				continue
			}

			claimed, err := queries.TouchScheduleLastRun(ctx, cp.authDB, schedule.Id, now.UTC())
			if err != nil {
				slog.Error("recording schedule last run failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
				continue
			}
			if !claimed {
				continue
			}

			panics.Go("schedule "+schedule.Name, func() { cp.fireSchedule(ctx, schedule) })
		}
	}
}

// fireSchedule runs a schedule's target: an orchestration run, or a fleet
// function fan-out (which, with function "converge", is a scheduled state apply).
// It is attributed to the schedule, since cron is the actor and an entry saying
// "system" would lose which rule it was. The event is published once the job
// exists, so it carries the job id tying the fire to its per-agent results
// rather than only announcing intent, and it records the selector and target
// count but not the args - the same rule the request-path fan-out follows, for
// the same reason.
func (cp *Controlplane) fireSchedule(ctx context.Context, schedule types.Schedule) {

	slog.Info("schedule firing", slog.String("schedule", schedule.Name), slog.Any("kind", schedule.Kind))

	switch schedule.Kind {
	case types.ScheduleKindOrchestration:
		orchestrationId, err := uuid.Parse(schedule.Target.OrchestrationId)
		if err != nil {
			slog.Error("schedule has an invalid orchestration id", slog.String("schedule", schedule.Name), slog.Any("error", err))
			cp.emitScheduleFailed(schedule, err)
			return
		}
		orchestration, err := queries.GetOrchestration(ctx, cp.authDB, orchestrationId, schedule.OrganisationId)
		if err != nil {
			slog.Error("schedule failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
			cp.emitScheduleFailed(schedule, err)
			return
		}
		run, err := cp.startOrchestrationRun(ctx, schedule.OrganisationId, orchestration)
		if err != nil {
			slog.Error("starting scheduled run failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
			cp.emitScheduleFailed(schedule, err)
			return
		}
		data := scheduleEventData(schedule)
		data["orchestration"] = orchestration.Name
		data["run_id"] = run.Id.String()
		cp.emitEvent("schedule", "fired", "", schedule.OrganisationId, data)
		cp.auditor().Machine(ctx, schedule.OrganisationId, types.ActorSchedule, "schedule "+schedule.Name,
			types.AuditOrchestrateRun, orchestration.Name,
			map[string]interface{}{"run_id": run.Id.String(), "cron": schedule.Cron})

	case types.ScheduleKindRun:
		job, online, dispatch, batchSize, err := cp.prepareJob(ctx, schedule.OrganisationId, schedule.Target.Selector, nil, schedule.Target.Function, schedule.Target.Args, schedule.Target.Batch, "schedule "+schedule.Name)
		if err != nil {
			slog.Error("schedule failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
			cp.emitScheduleFailed(schedule, err)
			return
		}
		data := scheduleEventData(schedule)
		data["function"] = schedule.Target.Function
		data["job_id"] = job.Id
		data["targets"] = job.Targets
		cp.emitEvent("schedule", "fired", "", schedule.OrganisationId, data)
		cp.auditor().Machine(ctx, schedule.OrganisationId, types.ActorSchedule, "schedule "+schedule.Name,
			audit.ActionFor(schedule.Target.Function), audit.SelectorSummary(schedule.Target.Selector),
			map[string]interface{}{"function": schedule.Target.Function, "job_id": job.Id, "targets": job.Targets})

		if batchSize == 0 {
			for _, agent := range online {
				if _, err := dispatch(agent); err != nil {
					slog.Error("scheduled dispatch failed", slog.String("schedule", schedule.Name), slog.String("agent_id", agent.Id), slog.Any("error", err))
				}
			}
		} else {
			panics.Go("batched rollout for schedule "+schedule.Name, func() { cp.runBatched(ctx, job.Id, online, batchSize, dispatch, nil) })
		}
	}
}

// scheduleEventData is the identity every schedule event carries. The name and
// cron are what an operator recognises ("nightly_converge, 0 3 * * *"); the id is
// what a consumer correlates on across fires.
//
// The target's args are deliberately absent, and callers add only the target's
// shape (which orchestration, which function). A run schedule's args are the
// function's arguments - a `command` line, a package name, a file's content - and
// an event is a broadcast object: it goes to every SSE reader in the org, to any
// webhook a reactor points at, and into the replay backlog. The job id is the
// handle to that detail, where the API still guards it.
func scheduleEventData(schedule types.Schedule) map[string]interface{} {
	return map[string]interface{}{
		"schedule":    schedule.Name,
		"schedule_id": schedule.Id.String(),
		"cron":        schedule.Cron,
		"kind":        schedule.Kind,
	}
}

// emitScheduleFailed reports a schedule that was due but could not run: its
// orchestration was deleted from the manifest, or its selector or function no
// longer resolves. Nothing else notices - the schedule simply stops doing its
// work, and a nightly converge that has silently not run for a week is the
// failure mode this event exists to page on.
func (cp *Controlplane) emitScheduleFailed(schedule types.Schedule, err error) {
	data := scheduleEventData(schedule)
	data["error"] = err.Error()
	cp.emitEvent("schedule", "failed", "", schedule.OrganisationId, data)
}
