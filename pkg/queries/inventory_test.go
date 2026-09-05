package queries

import (
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/testdb"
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

// TestReplacingAnInventoryDropsWhatIsGone replaces an inventory for a host that
// removed nano and upgraded openssl, and checks nothing stale survives.
func TestReplacingAnInventoryDropsWhatIsGone(t *testing.T) {

	db := testdb.Open(t)
	org := uuid.New()

	if err := ReplaceInventory(db, "web-01", org, []types.InstalledPackage{
		debian("openssl", "3.0.11-1"),
		debian("curl", "7.88.1-10"),
		debian("nano", "7.2-1"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(db, "web-01") })

	if err := ReplaceInventory(db, "web-01", org, []types.InstalledPackage{
		debian("openssl", "3.0.11-2"),
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}

	held, err := AgentInventory(db, "web-01")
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

	db := testdb.Open(t)
	org := uuid.New()

	if err := ReplaceInventory(db, "multi-01", org, []types.InstalledPackage{
		debian("libc6", "2.36-9+deb12u4"),
		debian("libc6", "2.36-9+deb12u4~i386"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(db, "multi-01") })

	held, err := AgentInventory(db, "multi-01")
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

	db := testdb.Open(t)
	org := uuid.New()

	for _, host := range []string{"web-01", "web-02", "web-03"} {
		if err := ReplaceInventory(db, host, org, []types.InstalledPackage{
			debian("openssl", "3.0.11-1"),
			debian("curl", "7.88.1-10"),
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { DeleteInventory(db, host) })
	}
	if err := ReplaceInventory(db, "web-03", org, []types.InstalledPackage{
		debian("openssl", "3.0.10-1"),
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}

	distinct, err := DistinctPackages(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(distinct) != 3 {
		t.Fatalf("got %d distinct packages, want 3 (two openssl versions and one curl): %+v", len(distinct), distinct)
	}

	behind, err := HostsWithPackage(db, org, "Debian:12", "openssl", "3.0.10-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(behind) != 1 || behind[0] != "web-03" {
		t.Errorf("hosts on the old openssl = %v, want just web-03", behind)
	}
	current, err := HostsWithPackage(db, org, "Debian:12", "openssl", "3.0.11-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(current) != 2 {
		t.Errorf("hosts on the current openssl = %v, want the other two", current)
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

	db := testdb.Open(t)
	org := uuid.New()

	if err := ReplaceInventory(db, "gentoo-01", org, []types.InstalledPackage{
		{Ecosystem: "", Package: "openssl", Version: "3.0.11"},
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(db, "gentoo-01") })

	distinct, err := DistinctPackages(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(distinct) != 1 || distinct[0].Package != "curl" {
		t.Errorf("distinct packages = %+v, want only the one with an ecosystem", distinct)
	}

	held, _ := AgentInventory(db, "gentoo-01")
	if len(held) != 2 {
		t.Errorf("the host's own inventory lost the unmatched package: %+v", held)
	}
}

// One organisation must not see another's inventory, which is the same rule
// every other scoped read follows.
func TestInventoryIsScopedToItsOrganisation(t *testing.T) {

	db := testdb.Open(t)
	ours, theirs := uuid.New(), uuid.New()

	if err := ReplaceInventory(db, "ours-01", ours, []types.InstalledPackage{debian("openssl", "3.0.11-1")}); err != nil {
		t.Fatal(err)
	}
	if err := ReplaceInventory(db, "theirs-01", theirs, []types.InstalledPackage{debian("openssl", "3.0.11-1")}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(db, "ours-01"); DeleteInventory(db, "theirs-01") })

	hosts, err := HostsWithPackage(db, ours, "Debian:12", "openssl", "3.0.11-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 || hosts[0] != "ours-01" {
		t.Errorf("hosts = %v, want only our own", hosts)
	}
}

// The coverage numbers are what stop an exposure answer from reading as a
// statement about the whole fleet.
func TestCoverageCountsHostsThatHaveReported(t *testing.T) {

	db := testdb.Open(t)
	org := uuid.New()

	hosts, _, err := InventoryCoverage(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if hosts != 0 {
		t.Errorf("an organisation with no inventories covers %d hosts", hosts)
	}

	for _, host := range []string{"web-01", "web-02"} {
		if err := ReplaceInventory(db, host, org, []types.InstalledPackage{debian("curl", "7.88.1-10")}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { DeleteInventory(db, host) })
	}

	hosts, oldest, err := InventoryCoverage(db, org)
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

	db := testdb.Open(t)
	org := uuid.New()

	if err := ReplaceInventory(db, "odd-01", org, []types.InstalledPackage{
		{Ecosystem: "Debian:12", Package: "", Version: "1.0"},
		{Ecosystem: "Debian:12", Package: "curl", Version: ""},
		debian("curl", "7.88.1-10"),
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { DeleteInventory(db, "odd-01") })

	held, err := AgentInventory(db, "odd-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(held) != 1 {
		t.Errorf("stored %d rows, want only the complete one: %+v", len(held), held)
	}
}
