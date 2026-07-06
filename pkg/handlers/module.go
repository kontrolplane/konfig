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

// moduleBody is the create/update request shape for a module.
type moduleBody struct {
	Name       string                   `json:"name"`
	Format     string                   `json:"format"`
	Document   string                   `json:"document"`
	Parameters []types.ModuleParameter `json:"parameters"`
}

// ListModules lists the caller's organisation modules.
func ListModules(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		modules, err := queries.ListModules(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching modules unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, modules)
	}
}

// GetModule returns a single module in the caller's organisation.
func GetModule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		moduleId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid module id", http.StatusBadRequest)
			return
		}

		module, err := queries.GetModule(db, moduleId, user.OrganisationId)
		if err != nil {
			http.Error(w, "module not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, module)
	}
}

// CreateModule creates a module in the caller's organisation. Manager-only.
func CreateModule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		body, validationError := decodeModuleBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		params := queries.CreateModuleParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Format:         body.Format,
			Document:       body.Document,
			Parameters:     body.Parameters,
		}

		moduleId, err := queries.CreateModule(db, params)
		if err != nil {
			log.Printf("module creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": moduleId})
	}
}

// UpdateModule replaces a module's fields. Manager-only.
func UpdateModule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		moduleId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid module id", http.StatusBadRequest)
			return
		}

		body, validationError := decodeModuleBody(r)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		params := queries.UpdateModuleParams{
			Name:       body.Name,
			Format:     body.Format,
			Document:   body.Document,
			Parameters: body.Parameters,
		}

		err = queries.UpdateModule(db, moduleId, actor.OrganisationId, params)
		if err != nil {
			http.Error(w, "module not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteModule removes a module from the caller's organisation. Manager-only.
func DeleteModule(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		moduleId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid module id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteModule(db, moduleId, actor.OrganisationId)
		if err != nil {
			log.Printf("deleting module failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// decodeModuleBody reads and validates a module request body, returning an
// error message when it is invalid.
func decodeModuleBody(r *http.Request) (moduleBody, string) {

	var body moduleBody
	err := json.NewDecoder(r.Body).Decode(&body)
	if err != nil {
		return moduleBody{}, err.Error()
	}

	if body.Name == "" {
		return moduleBody{}, "name is required"
	}
	if body.Format != "hcl" && body.Format != "yaml" {
		return moduleBody{}, "format must be hcl or yaml"
	}

	return body, ""
}
