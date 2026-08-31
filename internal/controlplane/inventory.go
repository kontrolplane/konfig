package controlplane

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/controlplane/advisories"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The installed-package inventory, and the exposure question it makes answerable.
//
// The collection path is one line of policy: an inventory arrives as the report
// of a `query packages` task and nowhere else. That is what keeps it dispatched
// by the same selectors, delivered over both transports, authorised by the same
// rule (a query is a read, so a `member` may run one), and stored beside every
// other task result - none of which a channel of its own would have inherited.

// recordInventory stores the inventory a `query packages` task just reported.
//
// Called from the task-result path for every query result, and it returns
// quietly for any query that is not `packages`: the alternative is the result
// handler knowing which query kinds mean something, which is exactly the sort of
// switch that gets forgotten when a kind is added.
func (cp *Controlplane) recordInventory(task *types.Task, organisationId uuid.UUID) {

	if cp.authDB == nil || task.TaskType != "query" || len(task.Report) == 0 {
		return
	}

	var report struct {
		Query string              `json:"query"`
		Rows  []map[string]string `json:"rows"`
	}
	if err := json.Unmarshal(task.Report, &report); err != nil || report.Query != "packages" {
		return
	}
	if len(report.Rows) == 0 {
		// An empty inventory is never stored. The agent already refuses to report
		// one (it errors instead), so an empty list here is a truncated or
		// mis-parsed report, and replacing a real inventory with it would turn a
		// host with two thousand packages into a host with nothing to patch.
		return
	}

	packages := make([]types.InstalledPackage, 0, len(report.Rows))
	for _, row := range report.Rows {
		packages = append(packages, types.InstalledPackage{
			Ecosystem: row["ecosystem"],
			Package:   row["package"],
			Version:   row["version"],
		})
	}

	if err := queries.ReplaceInventory(cp.authDB, task.AgentId, organisationId, packages); err != nil {
		slog.Error("storing a package inventory failed",
			slog.String("agent_id", task.AgentId), slog.Any("error", err))
		return
	}

	cp.emitEvent("inventory", "collected", task.AgentId, organisationId, map[string]interface{}{
		"packages": len(packages),
	})
}

// listInventory serves one agent's packages.
// patchDisabledMessage is what every gated patch surface answers with. It names
// the variable, because a 404 on a route the documentation describes is
// otherwise indistinguishable from a broken deployment.
const patchDisabledMessage = "the patch feature is not enabled on this controlplane (set KONFIG_ADVISORIES_ENABLED=true)"

// patchEnabled reports whether the patch feature is switched on at all.
//
// One switch for the whole feature rather than one per surface: the inventory
// read, the console's patch page and the advisory relay are the same feature
// asked from three places, and a deployment that has not opted into it should
// not have to discover that two of the three answer anyway.
// KONFIG_ADVISORIES_ENABLED is the switch because opting into the feature is the
// same decision as agreeing to the lookup, and advisories.New already reads it.
//
// /vulnerabilities is the single surface that stays reachable while off, and it
// has to be: it is what the console and `konfig vulnerabilities` read to learn
// that the feature is off.
func (cp *Controlplane) patchEnabled() bool { return cp.advisories.Enabled() }

func (cp *Controlplane) listInventory(w http.ResponseWriter, r *http.Request) {

	// Before the agent is looked up: whether the feature is on is not a fact
	// about this agent, and answering it first keeps a disabled deployment from
	// confirming which agent ids exist.
	if !cp.patchEnabled() {
		http.Error(w, patchDisabledMessage, http.StatusNotFound)
		return
	}

	agent, ok := cp.agentInCallerOrg(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}

	if cp.authDB == nil {
		handlers.JSON(w, http.StatusOK, []types.InstalledPackage{})
		return
	}

	packages, err := queries.AgentInventory(cp.authDB, agent.Id)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	handlers.JSON(w, http.StatusOK, packages)
}

// vulnerabilities serves the organisation's exposure: every advisory that
// matches something in the fleet's inventory, with the hosts holding it.
//
// It always answers with a report, never a bare list, because three different
// things read as "no vulnerabilities" and only one of them is good news: lookup
// not configured, no inventory collected yet, and a fleet with nothing known
// against it. The report says which.
func (cp *Controlplane) vulnerabilities(w http.ResponseWriter, r *http.Request) {

	// uuid.Nil with scoping off, which is what a deployment without
	// authentication runs as: every agent is visible and the coverage numbers
	// cover the whole fleet.
	organisationId, scoped := cp.scoped(r)

	report := types.VulnerabilityReport{
		Enabled:         cp.advisories.Enabled(),
		Source:          cp.advisories.Source(),
		Vulnerabilities: []types.Vulnerability{},
	}

	// Off is answered before anything is counted. What this owes a reader who
	// cannot open the feature is the reason, not fleet numbers they have no page
	// to read them on. Still a report rather than an empty list, for the reason
	// the whole type exists: an empty list reads as a clean fleet.
	if !report.Enabled {
		report.Error = "advisory lookup is not configured, so this is not a statement about the fleet"
		handlers.JSON(w, http.StatusOK, report)
		return
	}

	// Coverage before findings: "nine of a thousand hosts have ever reported an
	// inventory" is the single most important sentence on the page, and it is true
	// independently of what the advisory service goes on to say.
	if cp.authDB != nil {
		hosts, oldest, err := queries.InventoryCoverage(cp.authDB, organisationId)
		if err == nil {
			report.InventoriedHosts = hosts
			if oldest.Valid {
				report.OldestCollected = oldest.Time.UTC().Format(time.RFC3339)
			}
		}
	}
	if agents, err := cp.storage.ListAgents(); err == nil {
		for _, agent := range agents {
			if !scoped || agent.OrganisationId == organisationId {
				report.TotalHosts++
			}
		}
	}

	if cp.authDB == nil {
		handlers.JSON(w, http.StatusOK, report)
		return
	}

	packages, err := queries.DistinctPackages(cp.authDB, organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	matched, err := cp.advisories.Lookup(r.Context(), packages)
	if err != nil {
		// A lookup that failed is reported as a failure on the report rather than
		// as an HTTP error: the coverage numbers above are still worth showing, and
		// a page that renders nothing teaches the reader nothing about why.
		report.Error = err.Error()
		handlers.JSON(w, http.StatusOK, report)
		return
	}

	report.Vulnerabilities = cp.attachHosts(organisationId, packages, matched)

	// A single advisory can be requested by id, which is the question an operator
	// actually arrives with: "are we affected by CVE-2024-1234". Matched against
	// the aliases too, because a CVE number is rarely the advisory's own id.
	if wanted := strings.TrimSpace(r.URL.Query().Get("id")); wanted != "" {
		report.Vulnerabilities = filterByIdentifier(report.Vulnerabilities, wanted)
	}

	handlers.JSON(w, http.StatusOK, report)
}

// attachHosts turns the per-package advisory map into rows an operator reads:
// one per (advisory, package version), carrying the hosts that hold it.
func (cp *Controlplane) attachHosts(organisationId uuid.UUID, packages []types.InstalledPackage, matched map[string][]types.Vulnerability) []types.Vulnerability {

	rows := []types.Vulnerability{}

	for _, installed := range packages {
		found := matched[advisories.Key(installed)]
		if len(found) == 0 {
			continue
		}

		agents, err := queries.HostsWithPackage(cp.authDB, organisationId, installed.Ecosystem, installed.Package, installed.Version)
		if err != nil {
			slog.Error("listing hosts for a matched package failed",
				slog.String("package", installed.Package), slog.Any("error", err))
			continue
		}
		if len(agents) == 0 {
			// The inventory moved between the two reads. Reporting an advisory with
			// no hosts would be a row an operator cannot act on.
			continue
		}

		for _, advisory := range found {
			advisory.Ecosystem = installed.Ecosystem
			advisory.Package = installed.Package
			advisory.Version = installed.Version
			advisory.Agents = agents
			rows = append(rows, advisory)
		}
	}

	// Most-affected first, then by advisory id so the order is stable across
	// reads rather than following whatever the map iteration did.
	sort.SliceStable(rows, func(left, right int) bool {
		if len(rows[left].Agents) != len(rows[right].Agents) {
			return len(rows[left].Agents) > len(rows[right].Agents)
		}
		if rows[left].Id != rows[right].Id {
			return rows[left].Id < rows[right].Id
		}
		return rows[left].Package < rows[right].Package
	})

	return rows
}

// filterByIdentifier keeps the rows matching one advisory id or alias.
//
// Case-insensitive, because a CVE number is written both ways and an operator
// pasting one from a mail should not get an empty page for it.
func filterByIdentifier(rows []types.Vulnerability, wanted string) []types.Vulnerability {

	wanted = strings.ToUpper(wanted)

	kept := []types.Vulnerability{}
	for _, row := range rows {
		if strings.ToUpper(row.Id) == wanted {
			kept = append(kept, row)
			continue
		}
		for _, alias := range row.Aliases {
			if strings.ToUpper(alias) == wanted {
				kept = append(kept, row)
				break
			}
		}
	}

	return kept
}
