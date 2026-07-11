package main

import (
	"log"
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
			log.Printf("Schedule sweep failed: %v", err)
			continue
		}

		for _, schedule := range schedules {
			parsed, err := cron.Parse(schedule.Cron)
			if err != nil {
				log.Printf("Schedule %q has an invalid cron %q: %v", schedule.Name, schedule.Cron, err)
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
				log.Printf("Schedule %q: recording last run failed: %v", schedule.Name, err)
				continue
			}

			go cp.fireSchedule(schedule)
		}
	}
}

// fireSchedule runs a schedule's target: an orchestration run, or a fleet
// function fan-out (which, with function "converge", is a scheduled state apply).
func (cp *Controlplane) fireSchedule(schedule types.Schedule) {

	log.Printf("Schedule %q firing (%s)", schedule.Name, schedule.Kind)

	switch schedule.Kind {
	case types.ScheduleKindOrchestration:
		orchestrationID, err := uuid.Parse(schedule.Target.OrchestrationId)
		if err != nil {
			log.Printf("Schedule %q: invalid orchestration id: %v", schedule.Name, err)
			return
		}
		orchestration, err := queries.GetOrchestration(cp.authDB, orchestrationID, schedule.OrganisationId)
		if err != nil {
			log.Printf("Schedule %q: %v", schedule.Name, err)
			return
		}
		if _, err := cp.startOrchestrationRun(schedule.OrganisationId, orchestration); err != nil {
			log.Printf("Schedule %q: starting run failed: %v", schedule.Name, err)
		}

	case types.ScheduleKindRun:
		job, online, dispatch, batchSize, err := cp.prepareJob(schedule.OrganisationId, schedule.Target.Selector, schedule.Target.Function, schedule.Target.Args, schedule.Target.Batch)
		if err != nil {
			log.Printf("Schedule %q: %v", schedule.Name, err)
			return
		}
		if batchSize == 0 {
			for _, agent := range online {
				if _, err := dispatch(agent); err != nil {
					log.Printf("Schedule %q: dispatch to %s failed: %v", schedule.Name, agent.ID, err)
				}
			}
		} else {
			go cp.runBatched(job.ID, online, batchSize, dispatch)
		}
	}
}
