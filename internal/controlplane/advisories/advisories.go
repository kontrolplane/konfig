// Package advisories relays what an advisory database says about the packages a
// fleet holds.
//
// The position this package takes, and the reason it is small: konfig reports
// **exposure**, it does not audit. It knows what is installed - it collected that
// itself, through the `packages` query - and it asks somebody else what is known
// about it. Implementing the matching would mean implementing dpkg and rpm
// version-range comparison, and the failure mode of getting that subtly wrong is
// a page that says a host is safe. There is no version of that bug worth the
// independence.
//
// So it is **off by default**, and that is not timidity. Asking OSV about a
// fleet's packages sends that fleet's software inventory to a third party, which
// is a decision for whoever runs the deployment and not one a config-management
// tool may make on their behalf.
//
// The switch below is the whole patch feature's, not just this package's: the
// console's patch page, the per-host packages tab and the inventory read are
// gated on Enabled too (see the controlplane's patchEnabled), because opting
// into the feature is the same decision as agreeing to the lookup. Unset, those
// are not there at all; the one read that keeps answering is /vulnerabilities,
// which returns a report saying plainly that lookup is not configured - never an
// empty list, which would read as a clean fleet - and is how the console and the
// CLI learn the feature is off.
package advisories

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Configuration. Both are read once, at construction.
const (
	// enabledEnv turns lookup on. It is a separate switch from the URL so that
	// enabling it is a deliberate act rather than a side effect of overriding an
	// endpoint, and so the default endpoint needs no secret to use.
	enabledEnv = "KONFIG_ADVISORIES_ENABLED"
	// endpointEnv points at a different OSV-compatible service - a mirror inside
	// the network, which is how a deployment gets this without the egress.
	endpointEnv = "KONFIG_ADVISORIES_URL"
)

// defaultEndpoint is OSV.dev's public API. It is the OSV *service* rather than a
// downloaded database because the service does the per-ecosystem version-range
// comparison, which is the part this package deliberately does not implement.
const defaultEndpoint = "https://api.osv.dev"

// batchSize is how many packages go in one querybatch request. OSV accepts up to
// a thousand; five hundred keeps a request and its response comfortably small on
// a fleet with a few thousand distinct packages, and a bad request costs half as
// much to retry.
const batchSize = 500

// cacheTTL is how long an answer for one (ecosystem, package, version) is
// reused. A day, because an advisory is published against a version that does
// not change: the same Debian 12 base image asked again an hour later gets the
// same answer, and the fleet-wide read happens far more often than advisories
// appear.
const cacheTTL = 24 * time.Hour

// requestTimeout bounds one batch. Generous enough for a slow link and short
// enough that a hung service does not hold an HTTP handler open: an unanswered
// advisory lookup must degrade to "could not be completed", never to a page that
// never loads.
const requestTimeout = 30 * time.Second

// Client asks an advisory service about packages.
//
// The zero value is a disabled client: every lookup returns "not configured".
// That is the default deployment, and making it a valid state rather than a nil
// check is what keeps a forgotten constructor from being a panic on a read path.
type Client struct {
	endpoint string
	enabled  bool
	http     *http.Client

	mutex sync.Mutex
	// cache holds the advisory ids for one package version, keyed by
	// ecosystem/name/version.
	cache map[string]cached
	// details holds one advisory's own fields, which are fetched separately from
	// the batch that named it and change far less often than anything else here.
	details map[string]types.Vulnerability
}

type cached struct {
	ids     []string
	fetched time.Time
}

// New reads the configuration and returns a client. A disabled one is returned
// when the switch is not set, which is the default.
// The client carries its own bounds rather than using http.DefaultClient, which
// has none: an advisory service that accepts a connection and then says nothing
// would otherwise hold a request forever.
func New() *Client {

	endpoint := strings.TrimRight(strings.TrimSpace(os.Getenv(endpointEnv)), "/")
	if endpoint == "" {
		endpoint = defaultEndpoint
	}

	return &Client{
		endpoint: endpoint,
		enabled:  truthy(os.Getenv(enabledEnv)),
		http: &http.Client{
			Timeout: requestTimeout,
			Transport: &http.Transport{
				TLSHandshakeTimeout:   10 * time.Second,
				ResponseHeaderTimeout: 20 * time.Second,
			},
		},
		cache:   map[string]cached{},
		details: map[string]types.Vulnerability{},
	}
}

func truthy(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

// Enabled reports whether lookup is configured.
func (c *Client) Enabled() bool { return c != nil && c.enabled }

// Source names where an answer came from, for the report that carries it. A
// relayed verdict must never read as konfig's own.
func (c *Client) Source() string {
	if !c.Enabled() {
		return ""
	}
	return c.endpoint
}

// Lookup returns the advisories affecting each of the given packages, keyed by
// the same ecosystem/name/version key the caller can rebuild.
//
// It returns an error only for a failure that makes the whole answer unusable. A
// single package that could not be looked up is absent from the map rather than
// reported as clean, and the caller's coverage numbers are what make that
// visible.
// Every advisory named by any package is resolved once: the same DSA affects
// every host running the same base image, and fetching its summary per host
// would be the same request a thousand times.
func (c *Client) Lookup(ctx context.Context, packages []types.InstalledPackage) (map[string][]types.Vulnerability, error) {

	if !c.Enabled() {
		return nil, fmt.Errorf("advisory lookup is not configured (set %s=true)", enabledEnv)
	}

	wanted, ids := c.uncached(packages)

	if len(wanted) > 0 {
		fetched, err := c.fetchBatches(ctx, wanted)
		if err != nil {
			return nil, err
		}
		c.remember(wanted, fetched)
		for key, advisories := range fetched {
			ids[key] = advisories
		}
	}

	unique := map[string]bool{}
	for _, advisories := range ids {
		for _, id := range advisories {
			unique[id] = true
		}
	}
	c.resolveDetails(ctx, unique)

	result := map[string][]types.Vulnerability{}
	for key, advisories := range ids {
		if len(advisories) == 0 {
			continue
		}
		for _, id := range advisories {
			result[key] = append(result[key], c.detail(id))
		}
	}

	return result, nil
}

// Key is how a package's advisories are addressed in the returned map. Exported
// so the caller builds the same key rather than repeating the format.
func Key(installed types.InstalledPackage) string {
	return installed.Ecosystem + "\x1f" + installed.Package + "\x1f" + installed.Version
}

// uncached splits the request into what has to be asked and what is already
// known.
func (c *Client) uncached(packages []types.InstalledPackage) ([]types.InstalledPackage, map[string][]string) {

	c.mutex.Lock()
	defer c.mutex.Unlock()

	wanted := []types.InstalledPackage{}
	known := map[string][]string{}

	for _, installed := range packages {
		if installed.Ecosystem == "" || installed.Package == "" || installed.Version == "" {
			continue
		}
		key := Key(installed)
		if entry, ok := c.cache[key]; ok && time.Since(entry.fetched) < cacheTTL {
			known[key] = entry.ids
			continue
		}
		wanted = append(wanted, installed)
	}

	return wanted, known
}

// remember caches an answer, including an empty one: "this version has no known
// advisories" is as much an answer as a list of them, and not caching it would
// re-ask about every clean package on every read.
func (c *Client) remember(asked []types.InstalledPackage, fetched map[string][]string) {

	c.mutex.Lock()
	defer c.mutex.Unlock()

	now := time.Now()
	for _, installed := range asked {
		key := Key(installed)
		c.cache[key] = cached{ids: fetched[key], fetched: now}
	}
}

// osvQuery is one entry in a querybatch request.
type osvQuery struct {
	Package struct {
		Name      string `json:"name"`
		Ecosystem string `json:"ecosystem"`
	} `json:"package"`
	Version string `json:"version"`
}

// fetchBatches asks the service about every package, in batches.
// It expects one result per query, in order. A response of a different length is
// a service konfig cannot line up with its own request, and pairing them anyway
// would attribute one package's advisories to another - the exact wrong answer
// this whole package is arranged to avoid.
func (c *Client) fetchBatches(ctx context.Context, packages []types.InstalledPackage) (map[string][]string, error) {

	found := map[string][]string{}

	for start := 0; start < len(packages); start += batchSize {
		end := min(start+batchSize, len(packages))
		batch := packages[start:end]

		results, err := c.queryBatch(ctx, batch)
		if err != nil {
			return nil, err
		}
		if len(results) != len(batch) {
			return nil, fmt.Errorf("advisory service returned %d results for %d packages", len(results), len(batch))
		}

		for index, result := range results {
			ids := make([]string, 0, len(result.Vulns))
			for _, vuln := range result.Vulns {
				if vuln.Id != "" {
					ids = append(ids, vuln.Id)
				}
			}
			found[Key(batch[index])] = ids
		}
	}

	return found, nil
}

type osvBatchResult struct {
	Vulns []struct {
		Id string `json:"id"`
	} `json:"vulns"`
}

func (c *Client) queryBatch(ctx context.Context, batch []types.InstalledPackage) ([]osvBatchResult, error) {

	queries := make([]osvQuery, 0, len(batch))
	for _, installed := range batch {
		query := osvQuery{Version: installed.Version}
		query.Package.Name = installed.Package
		query.Package.Ecosystem = installed.Ecosystem
		queries = append(queries, query)
	}

	body, err := json.Marshal(map[string]any{"queries": queries})
	if err != nil {
		return nil, err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint+"/v1/querybatch", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")

	response, err := c.http.Do(request)
	if err != nil {
		return nil, fmt.Errorf("advisory lookup failed: %w", err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("advisory service returned %s", response.Status)
	}

	var decoded struct {
		Results []osvBatchResult `json:"results"`
	}
	if err := json.NewDecoder(response.Body).Decode(&decoded); err != nil {
		return nil, fmt.Errorf("advisory service returned an unreadable response: %w", err)
	}

	return decoded.Results, nil
}

// resolveDetails fetches the advisories whose fields are not already held.
//
// A failure here is not fatal: an advisory whose summary could not be fetched is
// still an advisory that matched, and reporting the match with only its id is far
// better than dropping it because its prose was unavailable.
// The id alone still identifies the advisory, which is what a reader searches
// for.
func (c *Client) resolveDetails(ctx context.Context, ids map[string]bool) {

	for id := range ids {
		c.mutex.Lock()
		_, known := c.details[id]
		c.mutex.Unlock()
		if known {
			continue
		}

		detail, err := c.fetchDetail(ctx, id)
		if err != nil {
			detail = types.Vulnerability{Id: id}
		}

		c.mutex.Lock()
		c.details[id] = detail
		c.mutex.Unlock()
	}
}

func (c *Client) fetchDetail(ctx context.Context, id string) (types.Vulnerability, error) {

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint+"/v1/vulns/"+id, nil)
	if err != nil {
		return types.Vulnerability{}, err
	}

	response, err := c.http.Do(request)
	if err != nil {
		return types.Vulnerability{}, err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return types.Vulnerability{}, fmt.Errorf("advisory %s returned %s", id, response.Status)
	}

	var decoded struct {
		Id       string   `json:"id"`
		Summary  string   `json:"summary"`
		Aliases  []string `json:"aliases"`
		Severity []struct {
			Type  string `json:"type"`
			Score string `json:"score"`
		} `json:"severity"`
		DatabaseSpecific struct {
			Severity string `json:"severity"`
		} `json:"database_specific"`
	}
	if err := json.NewDecoder(response.Body).Decode(&decoded); err != nil {
		return types.Vulnerability{}, err
	}

	return types.Vulnerability{
		Id:       id,
		Summary:  decoded.Summary,
		Aliases:  decoded.Aliases,
		Severity: pickSeverity(decoded.DatabaseSpecific.Severity, decoded.Severity),
	}, nil
}

// pickSeverity prefers the database's own word ("HIGH") over a CVSS vector,
// because that is what a reader can act on at a glance; the vector is the
// fallback rather than the headline.
func pickSeverity(word string, scores []struct {
	Type  string `json:"type"`
	Score string `json:"score"`
}) string {

	if word != "" {
		return word
	}
	for _, score := range scores {
		if score.Score != "" {
			return score.Type + " " + score.Score
		}
	}
	return ""
}

// detail returns what is known about one advisory, falling back to its id alone.
func (c *Client) detail(id string) types.Vulnerability {

	c.mutex.Lock()
	defer c.mutex.Unlock()

	if detail, ok := c.details[id]; ok {
		return detail
	}
	return types.Vulnerability{Id: id}
}
