package queries

import (
	"testing"
)

// An SSH host is an agentless machine the controlplane connects to and converges
// over SSH. Everything a selector matches on lives in its facts, so the facts
// surviving a round trip is what decides whether a host gets the configuration it
// was meant to get.

func TestSSHHostRoundTrip(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_ssh_host_test")

	id, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{
		OrganisationId: mine,
		Name:           "db-01",
		Address:        "10.0.0.5",
		User:           "ansible",
		Port:           2222,
		Facts:          map[string]string{"role": "database", "os": "debian"},
	})
	if err != nil {
		t.Fatal(err)
	}

	hosts, err := ListSSHHosts(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 {
		t.Fatalf("listed %d hosts, want 1", len(hosts))
	}

	host := hosts[0]
	if host.Id != id || host.Name != "db-01" || host.Address != "10.0.0.5" {
		t.Errorf("host = %+v, want the one that was created", host)
	}
	if host.User != "ansible" || host.Port != 2222 {
		t.Errorf("the connection details did not round trip: user %q port %d", host.User, host.Port)
	}
	if host.Facts["role"] != "database" || host.Facts["os"] != "debian" {
		t.Errorf("facts = %+v: a selector matches on these, so losing one silently changes what the host is configured with", host.Facts)
	}
}

// A host declared with no facts and no user takes the column defaults, and those
// defaults are what makes `konfig.hcl` short: an entry naming only an address is
// root on 22. The facts column is NOT NULL, so a nil map has to be written as an
// empty object rather than a JSON null.
func TestSSHHostDefaultsAndZeroValues(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_ssh_host_defaults_test")

	_, err := db.Exec(`INSERT INTO ssh_hosts (organisation_id, name, address) VALUES ($1, 'minimal', '10.0.0.9')`, mine)
	if err != nil {
		t.Fatal(err)
	}

	hosts, err := ListSSHHosts(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 {
		t.Fatalf("listed %d hosts, want 1", len(hosts))
	}
	if hosts[0].User != "root" || hosts[0].Port != 22 {
		t.Errorf("a host declared with only an address came back as %s@%s:%d, want root on 22", hosts[0].User, hosts[0].Address, hosts[0].Port)
	}
	if len(hosts[0].Facts) != 0 {
		t.Errorf("facts = %+v, want none", hosts[0].Facts)
	}

	// And the same through the write path, where a nil map has to become `{}`.
	if _, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{OrganisationId: mine, Name: "no-facts", Address: "10.0.0.10", User: "root", Port: 22}); err != nil {
		t.Fatal(err)
	}
	if hosts, err = ListSSHHosts(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 2 {
		t.Fatalf("listed %d hosts, want 2", len(hosts))
	}
}

// One tenant's inventory of machines is not another's, and an address is exactly
// the kind of thing that must not cross the boundary.
func TestSSHHostsAreScopedToTheirOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_ssh_host_scope_test")

	id, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{OrganisationId: mine, Name: "db-01", Address: "10.0.0.5", User: "root", Port: 22})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{OrganisationId: theirs, Name: "db-01", Address: "192.168.0.5", User: "root", Port: 22}); err != nil {
		t.Fatalf("two organisations cannot both name a host db-01: %v", err)
	}

	hosts, err := ListSSHHosts(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 || hosts[0].Address != "10.0.0.5" {
		t.Errorf("listed %+v, want only this organisation's host", hosts)
	}

	// Update and delete report no error for a row they did not touch, so the
	// assertion is on the row rather than on the return.
	if err := UpdateSSHHost(t.Context(), db, id, theirs, UpdateSSHHostParams{Name: "hijacked", Address: "0.0.0.0", User: "root", Port: 22}); err != nil {
		t.Fatal(err)
	}
	if err := DeleteSSHHost(t.Context(), db, id, theirs); err != nil {
		t.Fatal(err)
	}

	if hosts, err = ListSSHHosts(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 || hosts[0].Name != "db-01" || hosts[0].Address != "10.0.0.5" {
		t.Errorf("the host was changed or removed by another organisation: %+v", hosts)
	}
}

// Update replaces the facts wholesale rather than merging, so a fact removed
// from the declaration stops matching selectors. Merging would keep a stale
// `role` alive and keep sending the host a profile it is no longer meant to get.
func TestUpdateSSHHostReplacesFacts(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_ssh_host_update_test")

	id, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{
		OrganisationId: mine, Name: "db-01", Address: "10.0.0.5", User: "root", Port: 22,
		Facts: map[string]string{"role": "database", "retired": "no"},
	})
	if err != nil {
		t.Fatal(err)
	}

	err = UpdateSSHHost(t.Context(), db, id, mine, UpdateSSHHostParams{
		Name: "db-01", Address: "10.0.0.6", User: "ops", Port: 2222,
		Facts: map[string]string{"role": "cache"},
	})
	if err != nil {
		t.Fatal(err)
	}

	hosts, err := ListSSHHosts(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 1 {
		t.Fatalf("listed %d hosts, want 1", len(hosts))
	}
	host := hosts[0]
	if host.Address != "10.0.0.6" || host.User != "ops" || host.Port != 2222 {
		t.Errorf("the connection details did not update: %+v", host)
	}
	if host.Facts["role"] != "cache" {
		t.Errorf("role = %q, want the updated one", host.Facts["role"])
	}
	if _, stale := host.Facts["retired"]; stale {
		t.Error("a fact dropped from the update survived: the host keeps matching a selector it no longer satisfies")
	}
}

// The drift sweep reads every organisation's hosts, deliberately unscoped: it is
// the controlplane's own loop, and scoping it would mean listing organisations
// first and querying per organisation. Each host carries its organisation, so
// the boundary is kept where the state is rendered instead.
func TestListAllSSHHostsCoversEveryOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_ssh_host_all_test")

	all, err := ListAllSSHHosts(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if all == nil {
		t.Fatal("nil rather than an empty slice: the drift sweep ranges over this on every tick")
	}
	if len(all) != 0 {
		t.Fatalf("a fresh deployment has %d hosts", len(all))
	}

	for _, host := range []CreateSSHHostParams{
		{OrganisationId: mine, Name: "ours-01", Address: "10.0.0.1", User: "root", Port: 22},
		{OrganisationId: theirs, Name: "theirs-01", Address: "10.0.1.1", User: "root", Port: 22},
	} {
		if _, err := CreateSSHHost(t.Context(), db, host); err != nil {
			t.Fatal(err)
		}
	}

	if all, err = ListAllSSHHosts(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Fatalf("the sweep sees %d hosts, want both organisations'", len(all))
	}
	for _, host := range all {
		if host.OrganisationId != mine && host.OrganisationId != theirs {
			t.Errorf("a host came back without a usable organisation: %+v", host)
		}
	}
}

// Ordered by name, and an empty slice on a fresh organisation, which is the
// first thing the console asks for.
func TestListSSHHostsOrdersByNameAndNeverReturnsNil(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_ssh_host_list_test")

	hosts, err := ListSSHHosts(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if hosts == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}

	for _, name := range []string{"zulu", "alpha", "mike"} {
		if _, err := CreateSSHHost(t.Context(), db, CreateSSHHostParams{OrganisationId: mine, Name: name, Address: "10.0.0.1", User: "root", Port: 22}); err != nil {
			t.Fatal(err)
		}
	}

	if hosts, err = ListSSHHosts(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 3 {
		t.Fatalf("listed %d hosts, want 3", len(hosts))
	}
	if hosts[0].Name != "alpha" || hosts[1].Name != "mike" || hosts[2].Name != "zulu" {
		t.Errorf("order = %s, %s, %s; want them by name", hosts[0].Name, hosts[1].Name, hosts[2].Name)
	}
}
