package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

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

		JSON(w, http.StatusOK, schedule)
	}
}
