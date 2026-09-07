package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Every handler in the package answers through JSON, so its wire shape is the
// one contract shared by all of them: the console parses the body, and the
// status line is what its error handling branches on.
func TestJSONWritesStatusAndContentType(t *testing.T) {

	cases := []struct {
		name   string
		status int
		data   any
		want   string
	}{
		{"object", http.StatusOK, map[string]string{"status": "success"}, "{\n\t\"status\": \"success\"\n}\n"},
		{"created", http.StatusCreated, map[string]int{"count": 1}, "{\n\t\"count\": 1\n}\n"},
		{"string", http.StatusOK, "plain", "\"plain\"\n"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()

			if err := JSON(recorder, tc.status, tc.data); err != nil {
				t.Fatalf("JSON returned %v", err)
			}

			if recorder.Code != tc.status {
				t.Errorf("status = %d, want %d", recorder.Code, tc.status)
			}
			if contentType := recorder.Header().Get("Content-Type"); contentType != "application/json" {
				t.Errorf("Content-Type = %q, want application/json", contentType)
			}
			if body := recorder.Body.String(); body != tc.want {
				t.Errorf("body = %q, want %q", body, tc.want)
			}
		})
	}
}

// The trailing newline is not cosmetic: the API is read from a terminal as often
// as from the console, and a body without one runs into the next shell prompt.
// The indentation is the same bargain - these responses get pasted into issues.
func TestJSONIsIndentedAndNewlineTerminated(t *testing.T) {

	recorder := httptest.NewRecorder()

	if err := JSON(recorder, http.StatusOK, map[string]any{"nested": map[string]string{"key": "value"}}); err != nil {
		t.Fatal(err)
	}

	body := recorder.Body.String()
	if len(body) == 0 || body[len(body)-1] != '\n' {
		t.Errorf("body does not end in a newline: %q", body)
	}
	if want := "{\n\t\"nested\": {\n\t\t\"key\": \"value\"\n\t}\n}\n"; body != want {
		t.Errorf("body = %q, want %q", body, want)
	}
}

// An empty collection has to reach the client as [] and not null. Every list
// handler passes a query result straight through here, and a JSON null where the
// console expects an array is a crash in the browser rather than an empty table,
// so the difference between a nil slice and an empty one is a client bug waiting
// on whichever organisation has no rows yet.
func TestJSONDistinguishesNilFromEmptySlice(t *testing.T) {

	cases := []struct {
		name string
		data any
		want string
	}{
		{"nil slice", []string(nil), "null\n"},
		{"empty slice", []string{}, "[]\n"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()

			if err := JSON(recorder, http.StatusOK, tc.data); err != nil {
				t.Fatal(err)
			}
			if body := recorder.Body.String(); body != tc.want {
				t.Errorf("body = %q, want %q", body, tc.want)
			}
		})
	}
}

// The handlers that check JSON's error - GetUser, GetMembers, Logout - answer a
// failure with http.Error, which is only possible if nothing was written yet.
// Marshalling has to fail before the status line goes out, otherwise the client
// gets a 200 with a truncated body and the recovery path writes a superfluous
// header the runtime logs and drops.
func TestJSONLeavesTheResponseUntouchedWhenEncodingFails(t *testing.T) {

	recorder := httptest.NewRecorder()

	err := JSON(recorder, http.StatusOK, map[string]any{"unencodable": make(chan int)})
	if err == nil {
		t.Fatal("encoding a channel should fail")
	}

	if body := recorder.Body.String(); body != "" {
		t.Errorf("a failed encode wrote %q", body)
	}
	if contentType := recorder.Header().Get("Content-Type"); contentType != "" {
		t.Errorf("a failed encode set Content-Type to %q", contentType)
	}

	// The recovery the handlers actually run must still be able to set a status.
	http.Error(recorder, "internal server error", http.StatusInternalServerError)
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want the handler's 500 recovery to win", recorder.Code)
	}
}

// JSONWithHeaders is how a handler adds caching or location headers without
// hand-rolling the encode. The extra headers must not displace Content-Type,
// which is the one header the client dispatches on.
func TestJSONWithHeadersMergesExtraHeaders(t *testing.T) {

	recorder := httptest.NewRecorder()

	extra := http.Header{}
	extra.Set("Etag", `"abc"`)
	extra.Add("X-Trace", "one")
	extra.Add("X-Trace", "two")

	if err := JSONWithHeaders(recorder, http.StatusOK, map[string]string{"ok": "yes"}, extra); err != nil {
		t.Fatal(err)
	}

	if got := recorder.Header().Get("Etag"); got != `"abc"` {
		t.Errorf("Etag = %q, want %q", got, `"abc"`)
	}
	if got := recorder.Header().Values("X-Trace"); len(got) != 2 {
		t.Errorf("X-Trace = %v, want both values preserved", got)
	}
	if got := recorder.Header().Get("Content-Type"); got != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", got)
	}
}

// A nil header map is the common case - JSON itself calls through with one - so
// it must not be treated as an error or panic on the range.
func TestJSONWithHeadersAcceptsNilHeaders(t *testing.T) {

	recorder := httptest.NewRecorder()

	if err := JSONWithHeaders(recorder, http.StatusAccepted, []int{1, 2}, nil); err != nil {
		t.Fatal(err)
	}

	if recorder.Code != http.StatusAccepted {
		t.Errorf("status = %d, want 202", recorder.Code)
	}

	var decoded []int
	if err := json.Unmarshal(recorder.Body.Bytes(), &decoded); err != nil {
		t.Fatalf("body is not valid json: %v", err)
	}
	if len(decoded) != 2 {
		t.Errorf("decoded = %v, want the two elements written", decoded)
	}
}
