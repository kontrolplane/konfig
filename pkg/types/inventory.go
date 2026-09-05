package types

// The installed-package inventory, and what advisory data says about it.
//
// The split here is deliberate and is the roadmap's own position: konfig reports
// **exposure**, it does not audit. An InstalledPackage is a fact about a host
// that konfig collected itself and can vouch for. A Vulnerability is what an
// external advisory database says about that package, which konfig relays and
// does not verify - so the two are separate types, and anything rendering the
// second says where it came from.

// InstalledPackage is one package a host holds.
//
// Ecosystem is the distribution's package set as advisory data names it
// ("Debian:12", "Alpine:v3.19"), because a package name means different code in
// two distributions and an advisory is published against one of them. It is
// empty on a host whose distribution konfig has no mapping for, which reads as
// "cannot be matched" rather than as a guess.
type InstalledPackage struct {
	Ecosystem string `json:"ecosystem"`
	Package   string `json:"package"`
	Version   string `json:"version"`
}

// Vulnerability is one advisory, with the hosts whose inventory matches it.
//
// Id is the advisory's own identifier in the database it came from (a DSA, an
// RHSA, an OSV id); Aliases carries the CVE numbers it is also known by, which
// is what somebody searching for "CVE-2024-1234" actually has in hand.
type Vulnerability struct {
	Id       string   `json:"id"`
	Aliases  []string `json:"aliases,omitempty"`
	Summary  string   `json:"summary,omitempty"`
	Severity string   `json:"severity,omitempty"`
	// Package and Ecosystem name what matched, and Version the installed version
	// that matched - so the row says why this host is listed rather than only that
	// it is.
	Ecosystem string `json:"ecosystem"`
	Package   string `json:"package"`
	Version   string `json:"version"`
	// Agents are the hosts holding that exact version.
	Agents []string `json:"agents"`
}

// VulnerabilityReport is an organisation's exposure, with the honesty about its
// own coverage that makes it readable.
//
// Enabled and Source exist because this is the one thing in konfig that depends
// on an external service: a report with Enabled false is not a clean fleet, it is
// no answer, and a page that could not tell those apart would be the worst
// possible version of this feature.
type VulnerabilityReport struct {
	// Enabled is whether advisory lookup is configured at all.
	Enabled bool `json:"enabled"`
	// Source names where the advisory data came from, so a relayed verdict is
	// never mistaken for konfig's own.
	Source string `json:"source,omitempty"`
	// Error is why a lookup could not be completed, when it could not.
	Error string `json:"error,omitempty"`
	// InventoriedHosts is how many agents have reported an inventory, and
	// TotalHosts how many exist. An answer covering nine of a thousand hosts is
	// not a statement about the fleet, and the difference has to be on the page.
	InventoriedHosts int `json:"inventoried_hosts"`
	TotalHosts       int `json:"total_hosts"`
	// OldestCollected is when the stalest inventory in the answer was taken.
	OldestCollected string `json:"oldest_collected,omitempty"`

	Vulnerabilities []Vulnerability `json:"vulnerabilities"`
}
