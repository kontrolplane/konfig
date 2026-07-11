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

// orchestrationBody is the create/update request shape for an orchestration.
type orchestrationBody struct {
	Name  string       `json:"name"`
	Steps []types.Step `json:"steps"`
}

// ListOrchestrations lists the caller's organisation orchestrations.
func ListOrchestrations(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		orchestrations, err := queries.ListOrchestrations(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching orchestrations unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, orchestrations)
	}
}

// GetOrchestration returns a single orchestration in the caller's organisation.
func GetOrchestration(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid orchestration id", http.StatusBadRequest)
			return
		}

		orchestration, err := queries.GetOrchestration(db, id, user.OrganisationId)
		if err != nil {
			http.Error(w, "orchestration not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, orchestration)
	}
}

// CreateOrchestration creates an orchestration. Manager-only.
func CreateOrchestration(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		body, validationError := decodeOrchestrationBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		id, err := queries.CreateOrchestration(db, queries.CreateOrchestrationParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Steps:          body.Steps,
		})
		if err != nil {
			log.Printf("orchestration creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": id})
	}
}

// UpdateOrchestration replaces an orchestration's fields. Manager-only.
func UpdateOrchestration(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid orchestration id", http.StatusBadRequest)
			return
		}

		body, validationError := decodeOrchestrationBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		err = queries.UpdateOrchestration(db, id, actor.OrganisationId, body.Name, body.Steps)
		if err != nil {
			http.Error(w, "orchestration not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteOrchestration removes an orchestration. Manager-only.
func DeleteOrchestration(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid orchestration id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteOrchestration(db, id, actor.OrganisationId)
		if err != nil {
			http.Error(w, "orchestration not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// decodeOrchestrationBody reads and validates an orchestration request body.
func decodeOrchestrationBody(r *http.Request) (orchestrationBody, string) {

	var body orchestrationBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		return orchestrationBody{}, err.Error()
	}

	if body.Name == "" {
		return orchestrationBody{}, "name is required"
	}
	if len(body.Steps) == 0 {
		return orchestrationBody{}, "an orchestration needs at least one step"
	}

	seen := map[string]bool{}
	for _, step := range body.Steps {
		if step.Name == "" {
			return orchestrationBody{}, "every step needs a name"
		}
		if seen[step.Name] {
			return orchestrationBody{}, "step names must be unique: " + step.Name
		}
		seen[step.Name] = true
		if step.Function == "" {
			return orchestrationBody{}, "step " + step.Name + " needs a function"
		}
	}
	// A require that names an unknown step would deadlock the run; reject it here.
	for _, step := range body.Steps {
		for _, requisite := range step.Require {
			if !seen[requisite] {
				return orchestrationBody{}, "step " + step.Name + " requires unknown step " + requisite
			}
		}
	}

	return body, ""
}
