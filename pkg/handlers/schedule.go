package handlers

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/cron"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// scheduleBody is the create/update request shape for a schedule.
type scheduleBody struct {
	Name   string               `json:"name"`
	Cron   string               `json:"cron"`
	Kind   string               `json:"kind"`
	Target types.ScheduleTarget `json:"target"`
}

// ListSchedules lists the caller's organisation schedules.
func ListSchedules(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		schedules, err := queries.ListSchedules(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching schedules unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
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

		schedule, err := queries.GetSchedule(db, id, user.OrganisationId)
		if err != nil {
			http.Error(w, "schedule not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, schedule)
	}
}

// CreateSchedule creates a schedule. Manager-only.
func CreateSchedule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		body, validationError := decodeScheduleBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		id, err := queries.CreateSchedule(db, queries.CreateScheduleParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Cron:           body.Cron,
			Kind:           body.Kind,
			Target:         body.Target,
		})
		if err != nil {
			log.Printf("schedule creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": id})
	}
}

// UpdateSchedule replaces a schedule's fields. Manager-only.
func UpdateSchedule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid schedule id", http.StatusBadRequest)
			return
		}

		body, validationError := decodeScheduleBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		err = queries.UpdateSchedule(db, id, actor.OrganisationId, queries.UpdateScheduleParams{
			Name:   body.Name,
			Cron:   body.Cron,
			Kind:   body.Kind,
			Target: body.Target,
		})
		if err != nil {
			http.Error(w, "schedule not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteSchedule removes a schedule. Manager-only.
func DeleteSchedule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid schedule id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteSchedule(db, id, actor.OrganisationId)
		if err != nil {
			http.Error(w, "schedule not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// decodeScheduleBody reads and validates a schedule request body.
func decodeScheduleBody(r *http.Request) (scheduleBody, string) {

	var body scheduleBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		return scheduleBody{}, err.Error()
	}

	if body.Name == "" {
		return scheduleBody{}, "name is required"
	}
	if _, err := cron.Parse(body.Cron); err != nil {
		return scheduleBody{}, "invalid cron expression: " + err.Error()
	}

	switch body.Kind {
	case types.ScheduleKindRun:
		if body.Target.Function == "" {
			return scheduleBody{}, "a run schedule needs a target function"
		}
	case types.ScheduleKindOrchestration:
		if _, err := uuid.Parse(body.Target.OrchestrationId); err != nil {
			return scheduleBody{}, "an orchestration schedule needs a target orchestration_id"
		}
	default:
		return scheduleBody{}, "kind must be run or orchestration"
	}

	return body, ""
}
