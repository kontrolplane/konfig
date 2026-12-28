package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/cron"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// withNextRun fills in the schedule's next firing on this process's clock.
//
// time.Now() and not UTC on purpose: the sweep in
// internal/controlplane/schedule.go matches the cron against time.Now() in
// this same process, so the next run has to be read off the same wall clock or
// it is off by the host's offset. The result goes out in UTC like every other
// timestamp the api sends; the instant is what matters, not the zone it is
// written in.
//
// The minute it is already in counts when the schedule matches it and has not
// fired in it yet. cron.Next starts from the following minute, but the sweep
// only checks every 30s, so at 03:00:05 a `0 3 * * *` has not fired - and
// reporting tomorrow's 03:00 would tell an operator "in 23h" fifteen seconds
// before it runs. A last run inside this minute is the sweep's own record that
// it has.
func withNextRun(schedule *types.Schedule, now time.Time) {
	parsed, err := cron.Parse(schedule.Cron)
	if err != nil {
		return
	}
	minute := now.Truncate(time.Minute)
	if parsed.Match(now) && (schedule.LastRunAt == nil || schedule.LastRunAt.Before(minute)) {
		due := minute.UTC()
		schedule.NextRunAt = &due
		return
	}
	if next, ok := parsed.Next(now); ok {
		next = next.UTC()
		schedule.NextRunAt = &next
	}
}

// ListSchedules lists the caller's organisation schedules.
func ListSchedules(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		schedules, err := queries.ListSchedules(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching schedules unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		now := time.Now()
		for i := range schedules {
			withNextRun(&schedules[i], now)
		}

		JSON(w, http.StatusOK, schedules)
	}
}

// GetSchedule returns a single schedule in the caller's organisation.
func GetSchedule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid schedule id", http.StatusBadRequest)
			return
		}

		schedule, err := queries.GetSchedule(r.Context(), db, id, user.OrganisationId)
		if err != nil {
			http.Error(w, "schedule not found", http.StatusNotFound)
			return
		}

		withNextRun(&schedule, time.Now())

		JSON(w, http.StatusOK, schedule)
	}
}
