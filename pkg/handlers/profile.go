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

// profileBody is the create/update request shape for a profile.
type profileBody struct {
	Name     string          `json:"name"`
	Selector types.Selector  `json:"selector"`
	Format   string          `json:"format"`
	Document string          `json:"document"`
	Includes []types.Include `json:"includes"`
	Priority int             `json:"priority"`
}

// ListProfiles lists the caller's organisation profiles.
func ListProfiles(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		profiles, err := queries.ListProfiles(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching profiles unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, profiles)
	}
}

// GetProfile returns a single profile in the caller's organisation.
func GetProfile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		profileId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid profile id", http.StatusBadRequest)
			return
		}

		profile, err := queries.GetProfile(db, profileId, user.OrganisationId)
		if err != nil {
			http.Error(w, "profile not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, profile)
	}
}

// CreateProfile creates a profile in the caller's organisation. Manager-only.
func CreateProfile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		var body profileBody
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		validationError := validateProfileBody(body)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		params := queries.CreateProfileParams{
			OrganisationId: actor.OrganisationId,
			Name:           body.Name,
			Selector:       body.Selector,
			Format:         body.Format,
			Document:       body.Document,
			Includes:       body.Includes,
			Priority:       body.Priority,
		}

		profileId, err := queries.CreateProfile(db, params)
		if err != nil {
			log.Printf("profile creation failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"id": profileId})
	}
}

// UpdateProfile replaces a profile's fields. Manager-only.
func UpdateProfile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		profileId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid profile id", http.StatusBadRequest)
			return
		}

		var body profileBody
		err = json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		validationError := validateProfileBody(body)
		if validationError != "" {
			http.Error(w, validationError, http.StatusBadRequest)
			return
		}

		params := queries.UpdateProfileParams{
			Name:     body.Name,
			Selector: body.Selector,
			Format:   body.Format,
			Document: body.Document,
			Includes: body.Includes,
			Priority: body.Priority,
		}

		err = queries.UpdateProfile(db, profileId, actor.OrganisationId, params)
		if err != nil {
			http.Error(w, "profile not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteProfile removes a profile from the caller's organisation. Manager-only.
func DeleteProfile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		profileId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid profile id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteProfile(db, profileId, actor.OrganisationId)
		if err != nil {
			log.Printf("deleting profile failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// GetAgentToken returns the caller organisation's agent enrolment token.
func GetAgentToken(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		token, err := queries.GetAgentToken(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching agent token unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"agent_token": token})
	}
}

// RegenerateAgentToken issues a fresh agent enrolment token. Manager-only.
func RegenerateAgentToken(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		token, err := queries.RegenerateAgentToken(db, actor.OrganisationId)
		if err != nil {
			log.Printf("regenerating agent token failed: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"agent_token": token})
	}
}

// validateProfileBody returns an error message when the body is invalid, or the
// empty string when it is acceptable.
func validateProfileBody(body profileBody) string {

	if body.Name == "" {
		return "name is required"
	}

	if body.Format != "hcl" && body.Format != "yaml" {
		return "format must be hcl or yaml"
	}

	for _, requirement := range body.Selector.Requirements {
		if requirement.Fact == "" {
			return "each requirement needs a fact"
		}
	}

	return ""
}
