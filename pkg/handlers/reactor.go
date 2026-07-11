package handlers

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// reactorBody is the create/update request shape for a reactor.
type reactorBody struct {
	Name       string                 `json:"name"`
	Category   string                 `json:"category"`
	Event      string                 `json:"event"`
	Action     string                 `json:"action"`
	Function   string                 `json:"function"`
	Args       map[string]interface{} `json:"args"`
	WebhookURL string                 `json:"webhook_url"`
}

// ListReactors lists the caller's organisation reactors.
func ListReactors(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		reactors, err := queries.ListReactors(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching reactors unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, reactors)
	}
}

// GetReactor returns a single reactor in the caller's organisation.
func GetReactor(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		reactorId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid reactor id", http.StatusBadRequest)
			return
		}

		reactor, err := queries.GetReactor(db, reactorId, user.OrganisationId)
		if err != nil {
			http.Error(w, "reactor not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, reactor)
	}
}

// CreateReactor creates a reactor in the caller's organisation. Manager-only.
func CreateReactor(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		body, validationError := decodeReactorBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		reactorId, err := queries.CreateReactor(db, queries.CreateReactorParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Category:       body.Category,
			Event:          body.Event,
			Action:         body.Action,
			Function:       body.Function,
			Args:           body.Args,
			WebhookURL:     body.WebhookURL,
		})
		if err != nil {
			log.Printf("reactor creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": reactorId})
	}
}

// UpdateReactor replaces a reactor's fields. Manager-only.
func UpdateReactor(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		reactorId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid reactor id", http.StatusBadRequest)
			return
		}

		body, validationError := decodeReactorBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		err = queries.UpdateReactor(db, reactorId, actor.OrganisationId, queries.UpdateReactorParams{
			Name:       body.Name,
			Category:   body.Category,
			Event:      body.Event,
			Action:     body.Action,
			Function:   body.Function,
			Args:       body.Args,
			WebhookURL: body.WebhookURL,
		})
		if err != nil {
			http.Error(w, "reactor not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteReactor removes a reactor from the caller's organisation. Manager-only.
func DeleteReactor(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		reactorId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid reactor id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteReactor(db, reactorId, actor.OrganisationId)
		if err != nil {
			http.Error(w, "reactor not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// decodeReactorBody reads and validates a reactor request body, returning an
// error message when it is invalid.
func decodeReactorBody(r *http.Request) (reactorBody, string) {

	var body reactorBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		return reactorBody{}, err.Error()
	}

	if body.Name == "" {
		return reactorBody{}, "name is required"
	}

	switch body.Action {
	case types.ReactorActionConverge:
	case types.ReactorActionRun:
		if body.Function == "" {
			return reactorBody{}, "a run action requires a function"
		}
	case types.ReactorActionWebhook:
		if body.WebhookURL == "" {
			return reactorBody{}, "a webhook action requires a webhook_url"
		}
	default:
		return reactorBody{}, "action must be converge, run, or webhook"
	}

	return body, ""
}
