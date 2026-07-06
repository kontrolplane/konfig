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

// valueBody is the create/update request shape for a value.
type valueBody struct {
	Name     string            `json:"name"`
	Selector types.Selector    `json:"selector"`
	Data     map[string]string `json:"data"`
	Priority int               `json:"priority"`
}

// ListValues lists the caller's organisation values.
func ListValues(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		values, err := queries.ListValues(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching values unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, values)
	}
}

// GetValue returns a single value in the caller's organisation.
func GetValue(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		valueId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid value id", http.StatusBadRequest)
			return
		}

		value, err := queries.GetValue(db, valueId, user.OrganisationId)
		if err != nil {
			http.Error(w, "value not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, value)
	}
}

// CreateValue creates a value in the caller's organisation. Manager-only.
func CreateValue(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		var body valueBody
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if body.Name == "" {
			http.Error(w, "name is required", http.StatusBadRequest)
			return
		}

		params := queries.CreateValueParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Selector:       body.Selector,
			Data:           body.Data,
			Priority:       body.Priority,
		}

		valueId, err := queries.CreateValue(db, params)
		if err != nil {
			log.Printf("value creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": valueId})
	}
}

// UpdateValue replaces a value's fields. Manager-only.
func UpdateValue(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		valueId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid value id", http.StatusBadRequest)
			return
		}

		var body valueBody
		err = json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if body.Name == "" {
			http.Error(w, "name is required", http.StatusBadRequest)
			return
		}

		params := queries.UpdateValueParams{
			Name:     body.Name,
			Selector: body.Selector,
			Data:     body.Data,
			Priority: body.Priority,
		}

		err = queries.UpdateValue(db, valueId, actor.OrganisationId, params)
		if err != nil {
			http.Error(w, "value not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteValue removes a value from the caller's organisation. Manager-only.
func DeleteValue(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		valueId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid value id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteValue(db, valueId, actor.OrganisationId)
		if err != nil {
			log.Printf("deleting value failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
