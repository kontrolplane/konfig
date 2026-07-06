// Package handlers holds the HTTP handlers for the authentication and
// org/teams/users/invitations backend.
package handlers

import (
	"encoding/json"
	"net/http"
)

// JSON writes data as an indented JSON response with the given status.
func JSON(w http.ResponseWriter, status int, data any) error {
	return JSONWithHeaders(w, status, data, nil)
}

// JSONWithHeaders writes data as an indented JSON response with the given
// status and any extra headers.
func JSONWithHeaders(w http.ResponseWriter, status int, data any, headers http.Header) error {
	json, err := json.MarshalIndent(data, "", "\t")
	if err != nil {
		return err
	}

	json = append(json, '\n')

	for key, value := range headers {
		w.Header()[key] = value
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(json)

	return nil
}
