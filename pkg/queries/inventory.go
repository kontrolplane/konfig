package queries

import (
	"context"
	"database/sql"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The installed-package inventory, stored per agent.
//
// It arrives as the report of a `query packages` task and nothing else writes
// it, which is what keeps the collection path single: one query kind, dispatched
// by selector over whichever transport a host has, landing here.

// ReplaceInventory swaps an agent's whole inventory for the one just reported.
//
// A replace rather than an upsert, in one transaction. An upsert would leave
// behind every package the host has since removed, and a table that accumulates
// removed packages reports hosts as exposed through software they uninstalled -
// which is the same class of wrong answer as counting a purged dpkg entry, one
// layer up. Deleting first and inserting inside a transaction is what makes the
// swap atomic: a reader mid-collection sees the old inventory or the new one,
// never a partial one, and a failed insert leaves the previous answer in place
// rather than an empty one that reads as a clean host.
func ReplaceInventory(ctx context.Context, db *sql.DB, agentId string, organisationId uuid.UUID, packages []types.InstalledPackage) error {

	transaction, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer transaction.Rollback()

	if _, err := transaction.Exec(`DELETE FROM agent_inventory WHERE agent_id = $1`, agentId); err != nil {
		return err
	}

	// One statement for the whole inventory, not one per package.
	//
	// A Debian host reports somewhere between five hundred and several thousand
	// installed packages, and this used to be a prepared statement executed once
	// per row: that many sequential network round trips, with a write transaction
	// open and holding locks on the rows the DELETE above just removed for the
	// whole duration. Across a fleet answering `run query packages` at once, each
	// of those transactions also pins a pool connection for as long as it takes.
	//
	// unnest turns the three parallel arrays back into rows inside the database,
	// so the semantics are unchanged - same conflict clause, same transaction,
	// same atomic swap - and the cost is one round trip. pgx encodes a Go
	// []string as a postgres text[] natively, so the arrays need no marshalling.
	ecosystems := make([]string, 0, len(packages))
	names := make([]string, 0, len(packages))
	versions := make([]string, 0, len(packages))
	for _, installed := range packages {
		if installed.Package == "" || installed.Version == "" {
			continue
		}
		ecosystems = append(ecosystems, installed.Ecosystem)
		names = append(names, installed.Package)
		versions = append(versions, installed.Version)
	}

	if len(names) > 0 {
		_, err = transaction.Exec(
			`INSERT INTO agent_inventory (agent_id, organisation_id, ecosystem, package, version)
			 SELECT $1, $2, entry.ecosystem, entry.package, entry.version
			 FROM unnest($3::text[], $4::text[], $5::text[]) AS entry(ecosystem, package, version)
			 ON CONFLICT (agent_id, package, version) DO NOTHING`,
			agentId, organisationId, ecosystems, names, versions)
		if err != nil {
			return err
		}
	}

	return transaction.Commit()
}

// DeleteInventory forgets an agent's inventory, on deregister.
func DeleteInventory(ctx context.Context, db *sql.DB, agentId string) error {
	_, err := db.ExecContext(ctx, `DELETE FROM agent_inventory WHERE agent_id = $1`, agentId)
	return err
}

// DistinctPackages returns every (ecosystem, package, version) the organisation
// holds, once each.
//
// Distinct rather than per-host, because that is what an advisory lookup is asked
// about: a thousand hosts running the same Debian base image are one question,
// and asking it a thousand times would be a thousand times the work and the same
// answer. The hosts are attached afterwards by HostsForPackages.
//
// A row with no ecosystem is left out: konfig has no mapping for that
// distribution, so there is nothing to look the package up against, and guessing
// at the nearest ecosystem is how a host gets a confidently wrong verdict.
func DistinctPackages(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.InstalledPackage, error) {

	rows, err := db.QueryContext(ctx,
		`SELECT DISTINCT ecosystem, package, version FROM agent_inventory
		 WHERE organisation_id = $1 AND ecosystem <> ''
		 ORDER BY ecosystem, package, version`, organisationId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	packages := []types.InstalledPackage{}
	for rows.Next() {
		var installed types.InstalledPackage
		if err := rows.Scan(&installed.Ecosystem, &installed.Package, &installed.Version); err != nil {
			return nil, err
		}
		packages = append(packages, installed)
	}

	return packages, rows.Err()
}

// HostsForPackages returns the agent ids holding each of the asked-about
// package versions, keyed by the package.
//
// One query for the whole set, not one per package, and the reason is the shape
// of the caller. An exposure answer asks this about every distinct package an
// advisory matched: a fleet on a stale base image matches tens or hundreds of
// them at once, and asking per package meant that many sequential round trips
// inside a single API request, each one a pool connection taken and returned.
// The work in the database is the same index scan either way; what was being
// paid for was the network.
//
// unnest turns the three parallel arrays back into rows and joins the inventory
// against them, the same trick ReplaceInventory uses to write one - so the
// semantics of a single lookup are unchanged and the cost is one round trip.
// pgx encodes a Go []string as a postgres text[] natively, so nothing needs
// marshalling.
//
// The agents of each package come back sorted by agent id, which is what makes
// an exposure row stable across reads: the order is a property of the query, not
// of whatever order postgres happened to return rows in. A package nothing holds
// is absent from the map rather than present with an empty slice, so the caller
// can drop it without a second check. DISTINCT because the join multiplies: a
// tuple repeated in the asked-about set would otherwise repeat every host that
// holds it, and an exposure row is sorted by how many hosts are on it.
func HostsForPackages(ctx context.Context, db *sql.DB, organisationId uuid.UUID, packages []types.InstalledPackage) (map[types.InstalledPackage][]string, error) {

	hosts := map[types.InstalledPackage][]string{}
	if len(packages) == 0 {
		return hosts, nil
	}

	ecosystems := make([]string, 0, len(packages))
	names := make([]string, 0, len(packages))
	versions := make([]string, 0, len(packages))
	for _, installed := range packages {
		ecosystems = append(ecosystems, installed.Ecosystem)
		names = append(names, installed.Package)
		versions = append(versions, installed.Version)
	}

	rows, err := db.QueryContext(ctx,
		`SELECT DISTINCT inventory.ecosystem, inventory.package, inventory.version, inventory.agent_id
		 FROM agent_inventory AS inventory
		 JOIN unnest($2::text[], $3::text[], $4::text[]) AS wanted(ecosystem, package, version)
		   ON inventory.ecosystem = wanted.ecosystem
		  AND inventory.package = wanted.package
		  AND inventory.version = wanted.version
		 WHERE inventory.organisation_id = $1
		 ORDER BY inventory.ecosystem, inventory.package, inventory.version, inventory.agent_id`,
		organisationId, ecosystems, names, versions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var installed types.InstalledPackage
		var agentId string
		if err := rows.Scan(&installed.Ecosystem, &installed.Package, &installed.Version, &agentId); err != nil {
			return nil, err
		}
		hosts[installed] = append(hosts[installed], agentId)
	}

	return hosts, rows.Err()
}

// InventoryCoverage reports how many of the organisation's agents have an
// inventory at all, and when the oldest was collected.
//
// It is what stops a vulnerability page from being read as a statement about the
// whole fleet. An advisory answer covers the hosts that reported an inventory,
// and a fleet where half of them never ran the query is a fleet whose answer is
// half an answer - which has to be visible beside the answer, not inferred from
// its absence.
func InventoryCoverage(ctx context.Context, db *sql.DB, organisationId uuid.UUID) (hosts int, oldest sql.NullTime, err error) {

	err = db.QueryRowContext(ctx,
		`SELECT COUNT(DISTINCT agent_id), MIN(collected_at) FROM agent_inventory
		 WHERE organisation_id = $1`, organisationId).Scan(&hosts, &oldest)
	return hosts, oldest, err
}

// AgentInventory returns one agent's packages, for its detail view.
func AgentInventory(ctx context.Context, db *sql.DB, agentId string) ([]types.InstalledPackage, error) {

	rows, err := db.QueryContext(ctx,
		`SELECT ecosystem, package, version FROM agent_inventory
		 WHERE agent_id = $1 ORDER BY package, version`, agentId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	packages := []types.InstalledPackage{}
	for rows.Next() {
		var installed types.InstalledPackage
		if err := rows.Scan(&installed.Ecosystem, &installed.Package, &installed.Version); err != nil {
			return nil, err
		}
		packages = append(packages, installed)
	}

	return packages, rows.Err()
}
