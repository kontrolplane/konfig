// Package handlers holds the HTTP handlers for the authentication and
// org/teams/users/invitations backend.
package handlers

import (
	"encoding/json"
	"net/http"
	"os"
)

// JSON writes data as a JSON response with the given status.
func JSON(w http.ResponseWriter, status int, data any) error {
	return JSONWithHeaders(w, status, data, nil)
}

// JSONWithHeaders writes data as a JSON response with the given status and any
// extra headers.
//
// Indented by default, which is a deliberate bargain rather than an oversight:
// this API is read from a terminal as often as from the console, and these
// responses get pasted into issues. It is not free - MarshalIndent costs the
// extra work and roughly double the bytes, on responses that include the fleet's
// agent list and an agent's whole task history - so a deployment that serves a
// large fleet and reads none of it by eye can set KONFIG_COMPACT_JSON.
//
// Indentation is kept as an opt-in, because reading a response by hand is a real
// thing to want when debugging a deployment - it is just not what every request
// should pay for.
func JSONWithHeaders(w http.ResponseWriter, status int, data any, headers http.Header) error {

	// Encoded before anything is written, and that ordering is a guarantee rather
	// than an implementation detail: the handlers that check this error answer a
	// failure with http.Error, which only works while no status line has gone
	// out. Streaming straight into the ResponseWriter would send a 200 and then
	// discover the body cannot be encoded.
	var (
		encoded []byte
		err     error
	)
	if pretty {
		encoded, err = json.MarshalIndent(data, "", "\t")
	} else {
		encoded, err = json.Marshal(data)
	}
	if err != nil {
		return err
	}

	encoded = append(encoded, '\n')

	for key, value := range headers {
		w.Header()[key] = value
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(encoded)

	return nil
}

// pretty is the default. KONFIG_COMPACT_JSON turns it off for a deployment that
// would rather have the bytes.
var pretty = os.Getenv("KONFIG_COMPACT_JSON") != "true"
