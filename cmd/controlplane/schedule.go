package main

import (
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/cron"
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
func (cp *Controlplane) watchSchedules() {

	ticker := time.NewTicker(scheduleCheckInterval)
	defer ticker.Stop()

	for range ticker.C {
		now := time.Now()

		schedules, err := queries.ListAllSchedules(cp.authDB)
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

			// Record the fire time before dispatching so a concurrent sweep (or a
			// restart) does not fire the same occurrence twice. Stored in UTC to
			// match the rest of the schema's TIMESTAMP columns; otherwise the
			// read-back skews by the host offset and dedup misfires.
			if err := queries.TouchScheduleLastRun(cp.authDB, schedule.Id, now.UTC()); err != nil {
				slog.Error("recording schedule last run failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
				continue
			}

			go cp.fireSchedule(schedule)
		}
	}
}

// fireSchedule runs a schedule's target: an orchestration run, or a fleet
// function fan-out (which, with function "converge", is a scheduled state apply).
func (cp *Controlplane) fireSchedule(schedule types.Schedule) {

	slog.Info("schedule firing", slog.String("schedule", schedule.Name), slog.Any("kind", schedule.Kind))

	switch schedule.Kind {
	case types.ScheduleKindOrchestration:
		orchestrationId, err := uuid.Parse(schedule.Target.OrchestrationId)
		if err != nil {
			slog.Error("schedule has an invalid orchestration id", slog.String("schedule", schedule.Name), slog.Any("error", err))
			return
		}
		orchestration, err := queries.GetOrchestration(cp.authDB, orchestrationId, schedule.OrganisationId)
		if err != nil {
			slog.Error("schedule failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
			return
		}
		if _, err := cp.startOrchestrationRun(schedule.OrganisationId, orchestration); err != nil {
			slog.Error("starting scheduled run failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
		}

	case types.ScheduleKindRun:
		job, online, dispatch, batchSize, err := cp.prepareJob(schedule.OrganisationId, schedule.Target.Selector, schedule.Target.Function, schedule.Target.Args, schedule.Target.Batch)
		if err != nil {
			slog.Error("schedule failed", slog.String("schedule", schedule.Name), slog.Any("error", err))
			return
		}
		if batchSize == 0 {
			for _, agent := range online {
				if _, err := dispatch(agent); err != nil {
					slog.Error("scheduled dispatch failed", slog.String("schedule", schedule.Name), slog.String("agent_id", agent.Id), slog.Any("error", err))
				}
			}
		} else {
			go cp.runBatched(job.Id, online, batchSize, dispatch)
		}
	}
}
