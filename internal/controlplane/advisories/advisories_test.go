package advisories

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The behaviour worth pinning here is all about honesty and blast radius: that a
// disabled client says so rather than answering, that a package is never
// attributed the wrong advisory, and that asking about a thousand identical hosts
// does not become a thousand requests.

func enabled(t *testing.T, handler http.Handler) (*Client, *httptest.Server) {

	t.Helper()

	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)

	t.Setenv(enabledEnv, "true")
	t.Setenv(endpointEnv, server.URL)

	return New(), server
}

// Off by default, and off means "no answer" rather than "no vulnerabilities".
// This is the whole reason the report carries an Enabled field: an empty list
// from an unconfigured deployment would read as a clean fleet.
func TestADisabledClientRefusesRatherThanAnswering(t *testing.T) {

	client := New()

	if client.Enabled() {
		t.Fatal("advisory lookup is on with nothing configured; it sends the fleet's inventory to a third party")
	}
	if client.Source() != "" {
		t.Errorf("a disabled client names a source: %q", client.Source())
	}

	_, err := client.Lookup(context.Background(), []types.InstalledPackage{
		{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"},
	})
	if err == nil {
		t.Error("a disabled client answered a lookup instead of saying it is not configured")
	}
	if err != nil && !strings.Contains(err.Error(), enabledEnv) {
		t.Errorf("the error does not say how to turn it on: %v", err)
	}
}

// The zero value has to be usable, because it is what a controlplane assembled
// without EnableAuthentication holds.
func TestTheZeroValueIsADisabledClient(t *testing.T) {

	var client *Client
	if client.Enabled() {
		t.Error("a nil client reports itself enabled")
	}
	if client.Source() != "" {
		t.Error("a nil client names a source")
	}
}

func TestTheSwitchOnlyAcceptsAffirmatives(t *testing.T) {

	for _, value := range []string{"true", "TRUE", "1", "yes", "on"} {
		t.Setenv(enabledEnv, value)
		if !New().Enabled() {
			t.Errorf("%q did not turn lookup on", value)
		}
	}
	for _, value := range []string{"", "false", "0", "no", "maybe"} {
		t.Setenv(enabledEnv, value)
		if New().Enabled() {
			t.Errorf("%q turned lookup on", value)
		}
	}
}

// A response of a different length than the request cannot be lined up, and
// pairing it anyway would attribute one package's advisories to another - a
// confidently wrong verdict about which hosts are exposed, which is the worst
// failure this package can have.
func TestAMisalignedResponseIsRefused(t *testing.T) {

	client, _ := enabled(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Two packages asked about, one result returned.
		json.NewEncoder(w).Encode(map[string]any{
			"results": []map[string]any{{"vulns": []map[string]string{{"id": "DSA-1"}}}},
		})
	}))

	_, err := client.Lookup(context.Background(), []types.InstalledPackage{
		{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"},
		{Ecosystem: "Debian:12", Package: "curl", Version: "7.88.1-10"},
	})
	if err == nil {
		t.Fatal("a response that could not be lined up with the request was accepted")
	}
	if !strings.Contains(err.Error(), "results") {
		t.Errorf("the error does not name the mismatch: %v", err)
	}
}

// The happy path, and that each package gets its own advisories rather than the
// union of everybody's.
func TestEachPackageGetsItsOwnAdvisories(t *testing.T) {

	client, _ := enabled(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/vulns/") {
			id := strings.TrimPrefix(r.URL.Path, "/v1/vulns/")
			json.NewEncoder(w).Encode(map[string]any{
				"id":                id,
				"summary":           "a problem in " + id,
				"aliases":           []string{"CVE-2024-0001"},
				"database_specific": map[string]string{"severity": "HIGH"},
			})
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"results": []map[string]any{
			{"vulns": []map[string]string{{"id": "DSA-1"}}},
			{}, // curl: nothing known, which is an answer.
		}})
	}))

	openssl := types.InstalledPackage{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"}
	curl := types.InstalledPackage{Ecosystem: "Debian:12", Package: "curl", Version: "7.88.1-10"}

	matched, err := client.Lookup(context.Background(), []types.InstalledPackage{openssl, curl})
	if err != nil {
		t.Fatal(err)
	}

	if len(matched[Key(openssl)]) != 1 {
		t.Fatalf("openssl matched %v", matched[Key(openssl)])
	}
	// A package with nothing known against it is absent rather than present with
	// an empty list, so a caller cannot render it as a row.
	if _, present := matched[Key(curl)]; present {
		t.Errorf("curl, with no advisories, produced a row: %v", matched[Key(curl)])
	}

	// The detail lookup is what makes a row readable: an id alone tells an
	// operator nothing they can triage.
	advisory := matched[Key(openssl)][0]
	if advisory.Summary == "" || advisory.Severity != "HIGH" {
		t.Errorf("the advisory carries no detail: %+v", advisory)
	}
	// The alias is what an operator actually has in hand - a CVE number, not a DSA.
	if len(advisory.Aliases) != 1 || advisory.Aliases[0] != "CVE-2024-0001" {
		t.Errorf("the CVE alias was lost: %+v", advisory)
	}
}

// An advisory whose detail could not be fetched is still an advisory that
// matched. Dropping it because its prose was unavailable would hide a real match.
func TestAnAdvisoryWithNoDetailIsStillReported(t *testing.T) {

	client, _ := enabled(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/vulns/") {
			http.Error(w, "gone", http.StatusInternalServerError)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"results": []map[string]any{
			{"vulns": []map[string]string{{"id": "DSA-9"}}},
		}})
	}))

	openssl := types.InstalledPackage{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"}

	matched, err := client.Lookup(context.Background(), []types.InstalledPackage{openssl})
	if err != nil {
		t.Fatal(err)
	}
	if len(matched[Key(openssl)]) != 1 || matched[Key(openssl)][0].Id != "DSA-9" {
		t.Errorf("a match was dropped because its detail failed: %v", matched[Key(openssl)])
	}
}

// A thousand hosts running one base image are one question. Asking it per host,
// or re-asking on every page load, would be a self-inflicted denial of service
// against somebody else's free service.
func TestAnAnswerIsCachedIncludingACleanOne(t *testing.T) {

	var mutex sync.Mutex
	batches := 0

	client, _ := enabled(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/vulns/") {
			json.NewEncoder(w).Encode(map[string]any{"id": "DSA-1"})
			return
		}
		mutex.Lock()
		batches++
		mutex.Unlock()

		var request struct {
			Queries []json.RawMessage `json:"queries"`
		}
		json.NewDecoder(r.Body).Decode(&request)
		results := make([]map[string]any, len(request.Queries))
		for index := range results {
			results[index] = map[string]any{}
		}
		if len(results) > 0 {
			results[0] = map[string]any{"vulns": []map[string]string{{"id": "DSA-1"}}}
		}
		json.NewEncoder(w).Encode(map[string]any{"results": results})
	}))

	packages := []types.InstalledPackage{
		{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"},
		{Ecosystem: "Debian:12", Package: "curl", Version: "7.88.1-10"},
	}

	for round := 0; round < 3; round++ {
		if _, err := client.Lookup(context.Background(), packages); err != nil {
			t.Fatal(err)
		}
	}

	mutex.Lock()
	defer mutex.Unlock()
	if batches != 1 {
		// Both the matched and the clean package must be cached: caching only the
		// matches would re-ask about every clean package on every read, which on a
		// real fleet is nearly all of them.
		t.Errorf("%d batch requests for the same packages, want 1", batches)
	}
}

// A package with no ecosystem cannot be looked up: konfig has no mapping for that
// distribution, and asking with an empty ecosystem would either error or, worse,
// match something from another one.
func TestAPackageWithNoEcosystemIsNotAsked(t *testing.T) {

	asked := 0

	client, _ := enabled(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Queries []json.RawMessage `json:"queries"`
		}
		json.NewDecoder(r.Body).Decode(&request)
		asked += len(request.Queries)
		results := make([]map[string]any, len(request.Queries))
		for index := range results {
			results[index] = map[string]any{}
		}
		json.NewEncoder(w).Encode(map[string]any{"results": results})
	}))

	if _, err := client.Lookup(context.Background(), []types.InstalledPackage{
		{Ecosystem: "", Package: "openssl", Version: "3.0.11-1"},
		{Ecosystem: "Debian:12", Package: "", Version: "3.0.11-1"},
		{Ecosystem: "Debian:12", Package: "curl", Version: ""},
		{Ecosystem: "Debian:12", Package: "curl", Version: "7.88.1-10"},
	}); err != nil {
		t.Fatal(err)
	}

	if asked != 1 {
		t.Errorf("asked about %d packages, want only the one that is fully identified", asked)
	}
}

// A service that answers with something other than 200, or with a body that is
// not the shape it promises, must produce an error rather than a clean fleet.
func TestAFailingServiceIsAnErrorNotACleanFleet(t *testing.T) {

	cases := map[string]http.HandlerFunc{
		"a server error": func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "down", http.StatusBadGateway)
		},
		"an unreadable body": func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte("not json"))
		},
	}

	for name, handler := range cases {
		t.Run(name, func(t *testing.T) {
			client, _ := enabled(t, handler)
			_, err := client.Lookup(context.Background(), []types.InstalledPackage{
				{Ecosystem: "Debian:12", Package: "openssl", Version: "3.0.11-1"},
			})
			if err == nil {
				t.Error("a broken advisory service produced an answer")
			}
		})
	}
}

// The severity a reader can act on at a glance is the database's own word; a
// CVSS vector is the fallback rather than the headline.
func TestSeverityPrefersTheReadableWord(t *testing.T) {

	scores := []struct {
		Type  string `json:"type"`
		Score string `json:"score"`
	}{{Type: "CVSS_V3", Score: "9.8"}}

	if got := pickSeverity("CRITICAL", scores); got != "CRITICAL" {
		t.Errorf("severity = %q, want the database's own word", got)
	}
	if got := pickSeverity("", scores); got != "CVSS_V3 9.8" {
		t.Errorf("severity with no word = %q", got)
	}
	if got := pickSeverity("", nil); got != "" {
		t.Errorf("severity with nothing = %q", got)
	}
}
