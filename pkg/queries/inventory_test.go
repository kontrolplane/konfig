package queries

import (
	"context"
	"database/sql"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The inventory's storage rules are the ones a wrong answer hides behind: a
// replace that leaves removed packages behind reports hosts as exposed through
// software they uninstalled, and a distinct read that misses a version asks the
// advisory service the wrong question. Both fail silently, so both are tested
// against a real database.

func debian(name, version string) types.InstalledPackage {
	return types.InstalledPackage{Ecosystem: "Debian:12", Package: name, Version: version}
}

// fleet registers an organisation and the hosts a test is about to collect an
// inventory from, and returns the organisation's id.
//
// These tests used to invent a uuid and write an inventory for a host that was
// never registered. Migration 0019 gave agent_inventory foreign keys onto agents
// and organisations, so that fixture is now refused on insert - which is the
// point of the constraint: an inventory attributing packages to a host nothing
// knows about is a row no exposure answer can ever be checked against.
//
// The database is each test's own throwaway schema rather than the shared one
// testdb.Open hands out. Host ids are the primary key of a global agents table,
// and these fixtures name hosts like "web-01" - which was harmless while nothing
// registered them, and is a collision with every other package seeding a fleet
// now that they have to exist.
func fleet(t *testing.T, db *sql.DB, hosts ...string) uuid.UUID {
	t.Helper()

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, t.Name()).Scan(&org); err != nil {
		t.Fatalf("registering an organisation: %v", err)
	}

	for _, host := range hosts {
		_, err := db.Exec(
			`INSERT INTO agents (id, name, status, last_seen, organisation_id) VALUES ($1, $1, 'online', now(), $2)`,
			host, org,
		)
		if err != nil {
			t.Fatalf("registering agent %q: %v", host, err)
		}
	}

	return org
}

// TestReplacingAnInventoryDropsWhatIsGone replaces an inventory for a host that
// removed nano and upgraded openssl, and checks nothing stale survives.
func TestReplacingAnInventoryDropsWhatIsGone(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_replace_test")
	org := fleet(t, db, "web-01")

	if err := ReplaceInventory(t.Context(), db, "web-01", org, []types.InstalledPackage{
		debian("openssl", "3.0.11-1"),
		debian("curl", "7.88.1-10"),
		debian("nano", "7.2-1"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(context.Background(), db, "web-01") })

	if err := ReplaceInventory(t.Context(), db, "web-01", org, []types.InstalledPackage{
		debian("openssl", "3.0.11-2"),
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}

	held, err := AgentInventory(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 2 {
		t.Fatalf("the host holds %d packages, want 2: %+v", len(held), held)
	}
	for _, installed := range held {
		if installed.Package == "nano" {
			t.Error("a removed package survived the replace: the host would be reported as exposed through software it uninstalled")
		}
		if installed.Package == "openssl" && installed.Version != "3.0.11-2" {
			t.Errorf("the old openssl version survived: %+v", installed)
		}
	}
}

// A multi-arch Debian host genuinely holds two versions of one name, and a
// primary key that could not express that would silently drop one.
func TestOneNameCanHoldTwoVersions(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_multiarch_test")
	org := fleet(t, db, "multi-01")

	if err := ReplaceInventory(t.Context(), db, "multi-01", org, []types.InstalledPackage{
		debian("libc6", "2.36-9+deb12u4"),
		debian("libc6", "2.36-9+deb12u4~i386"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(context.Background(), db, "multi-01") })

	held, err := AgentInventory(t.Context(), db, "multi-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 2 {
		t.Errorf("got %d rows for one name at two versions, want 2: %+v", len(held), held)
	}
}

// The distinct read is what the advisory service is asked about: a thousand
// hosts on one base image are one question, and a version present on any host
// has to appear exactly once.
//
// One host is behind on openssl, which is a second question. And the hosts
// come back attached to the right version, which is what makes an advisory
// row actionable rather than a name.
func TestDistinctPackagesAsksOneQuestionPerVersion(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_distinct_test")
	org := fleet(t, db, "web-01", "web-02", "web-03")

	for _, host := range []string{"web-01", "web-02", "web-03"} {
		if err := ReplaceInventory(t.Context(), db, host, org, []types.InstalledPackage{
			debian("openssl", "3.0.11-1"),
			debian("curl", "7.88.1-10"),
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { DeleteInventory(context.Background(), db, host) })
	}
	if err := ReplaceInventory(t.Context(), db, "web-03", org, []types.InstalledPackage{
		debian("openssl", "3.0.10-1"),
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}

	distinct, err := DistinctPackages(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(distinct) != 3 {
		t.Fatalf("got %d distinct packages, want 3 (two openssl versions and one curl): %+v", len(distinct), distinct)
	}

	hosts, err := HostsForPackages(t.Context(), db, org, distinct)
	if err != nil {
		t.Fatal(err)
	}
	behind := hosts[debian("openssl", "3.0.10-1")]
	if len(behind) != 1 || behind[0] != "web-03" {
		t.Errorf("hosts on the old openssl = %v, want just web-03", behind)
	}
	if current := hosts[debian("openssl", "3.0.11-1")]; len(current) != 2 {
		t.Errorf("hosts on the current openssl = %v, want the other two", current)
	}
}

// The whole matched set is one question, not one question per package.
//
// The exposure answer asks this about every package an advisory matched, and it
// used to ask per package: a fleet matching hundreds of them paid hundreds of
// sequential round trips inside one API request. What the grouped read has to
// keep is what the loop gave: each package's own hosts, nobody else's, sorted by
// agent id so the report is stable across reads - and a package nothing holds
// simply absent, which is what lets the caller drop a row it cannot act on.
//
// A package asked about twice is asked about here deliberately: the join
// multiplies, so without the DISTINCT a repeated tuple would report every host
// on it twice and inflate the "most affected" ordering the report sorts by.
func TestHostsForPackagesAnswersTheWholeSetAtOnce(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_hosts_test")
	org := fleet(t, db, "web-02", "web-01", "db-01")

	for _, host := range []string{"web-01", "web-02"} {
		if err := ReplaceInventory(t.Context(), db, host, org, []types.InstalledPackage{
			debian("openssl", "3.0.11-1"),
			debian("curl", "7.88.1-10"),
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { DeleteInventory(context.Background(), db, host) })
	}
	if err := ReplaceInventory(t.Context(), db, "db-01", org, []types.InstalledPackage{debian("curl", "7.88.1-10")}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(context.Background(), db, "db-01") })

	hosts, err := HostsForPackages(t.Context(), db, org, []types.InstalledPackage{
		debian("openssl", "3.0.11-1"),
		debian("curl", "7.88.1-10"),
		debian("curl", "7.88.1-10"),
		debian("nothing-holds-this", "1.0"),
	})
	if err != nil {
		t.Fatal(err)
	}

	if got := hosts[debian("openssl", "3.0.11-1")]; len(got) != 2 || got[0] != "web-01" || got[1] != "web-02" {
		t.Errorf("openssl hosts = %v, want [web-01 web-02] in that order", got)
	}
	if got := hosts[debian("curl", "7.88.1-10")]; len(got) != 3 {
		t.Errorf("curl hosts = %v, want all three exactly once despite being asked about twice", got)
	}
	if _, present := hosts[debian("nothing-holds-this", "1.0")]; present {
		t.Errorf("a package no host holds came back as a key: %v", hosts)
	}
}

// Asking about nothing is not a query. An advisory lookup that matched nothing
// would otherwise send an empty array to postgres to be told what it already
// knows.
func TestHostsForNoPackagesAsksNothing(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_nohosts_test")
	org := fleet(t, db)

	hosts, err := HostsForPackages(t.Context(), db, org, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 0 {
		t.Errorf("hosts = %v, want empty", hosts)
	}
}

// A host whose distribution konfig has no ecosystem mapping for cannot be
// matched against anything, and asking with an empty ecosystem would either
// error or match another distribution's advisory.
//
// It is still in the host's own inventory: "what is installed" and "what
// can be matched" are different questions, and the host's list is the
// first.
func TestAPackageWithNoEcosystemIsNotAsked(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_ecosystem_test")
	org := fleet(t, db, "gentoo-01")

	if err := ReplaceInventory(t.Context(), db, "gentoo-01", org, []types.InstalledPackage{
		{Ecosystem: "", Package: "openssl", Version: "3.0.11"},
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(context.Background(), db, "gentoo-01") })

	distinct, err := DistinctPackages(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(distinct) != 1 || distinct[0].Package != "curl" {
		t.Errorf("distinct packages = %+v, want only the one with an ecosystem", distinct)
	}

	held, _ := AgentInventory(t.Context(), db, "gentoo-01")
	if len(held) != 2 {
		t.Errorf("the host's own inventory lost the unmatched package: %+v", held)
	}
}

// One organisation must not see another's inventory, which is the same rule
// every other scoped read follows.
func TestInventoryIsScopedToItsOrganisation(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_scope_test")
	ours, theirs := fleet(t, db, "ours-01"), fleet(t, db, "theirs-01")

	if err := ReplaceInventory(t.Context(), db, "ours-01", ours, []types.InstalledPackage{debian("openssl", "3.0.11-1")}); err != nil {
		t.Fatal(err)
	}
	if err := ReplaceInventory(t.Context(), db, "theirs-01", theirs, []types.InstalledPackage{debian("openssl", "3.0.11-1")}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		DeleteInventory(context.Background(), db, "ours-01")
		DeleteInventory(context.Background(), db, "theirs-01")
	})

	hosts, err := HostsForPackages(t.Context(), db, ours, []types.InstalledPackage{debian("openssl", "3.0.11-1")})
	if err != nil {
		t.Fatal(err)
	}
	if held := hosts[debian("openssl", "3.0.11-1")]; len(held) != 1 || held[0] != "ours-01" {
		t.Errorf("hosts = %v, want only our own", held)
	}
}

// The coverage numbers are what stop an exposure answer from reading as a
// statement about the whole fleet.
func TestCoverageCountsHostsThatHaveReported(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_coverage_test")
	org := fleet(t, db, "web-01", "web-02")

	hosts, _, err := InventoryCoverage(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if hosts != 0 {
		t.Errorf("an organisation with no inventories covers %d hosts", hosts)
	}

	for _, host := range []string{"web-01", "web-02"} {
		if err := ReplaceInventory(t.Context(), db, host, org, []types.InstalledPackage{debian("curl", "7.88.1-10")}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { DeleteInventory(context.Background(), db, host) })
	}

	hosts, oldest, err := InventoryCoverage(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if hosts != 2 {
		t.Errorf("coverage = %d hosts, want 2", hosts)
	}
	if !oldest.Valid {
		t.Error("no collection time, so an operator cannot tell a fresh answer from a stale one")
	}
}

// A package with no name or no version cannot be matched and cannot be shown, so
// it is dropped rather than stored as a row that means nothing.
func TestIncompleteRowsAreNotStored(t *testing.T) {

	db := testDB(t, "konfig_queries_inventory_incomplete_test")
	org := fleet(t, db, "odd-01")

	if err := ReplaceInventory(t.Context(), db, "odd-01", org, []types.InstalledPackage{
		{Ecosystem: "Debian:12", Package: "", Version: "1.0"},
		{Ecosystem: "Debian:12", Package: "curl", Version: ""},
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(context.Background(), db, "odd-01") })

	held, err := AgentInventory(t.Context(), db, "odd-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 1 {
		t.Errorf("stored %d rows, want only the complete one: %+v", len(held), held)
	}
}
