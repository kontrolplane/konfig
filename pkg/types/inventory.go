package types

// The installed-package inventory, and what advisory data says about it.
//
// The split is deliberate: konfig reports exposure, it does not audit. An
// InstalledPackage is a fact konfig collected itself and can vouch for; a
// Vulnerability is what an external advisory database says about that package,
// which konfig relays and does not verify. Hence two types, and anything
// rendering the second says where it came from.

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
// Ecosystem, Package and Version name what matched, so the row says why a host
// is listed rather than only that it is, and Agents are the hosts holding that
// exact version.
type Vulnerability struct {
	Id        string   `json:"id"`
	Aliases   []string `json:"aliases,omitempty"`
	Summary   string   `json:"summary,omitempty"`
	Severity  string   `json:"severity,omitempty"`
	Ecosystem string   `json:"ecosystem"`
	Package   string   `json:"package"`
	Version   string   `json:"version"`
	Agents    []string `json:"agents"`
}

// VulnerabilityReport is an organisation's exposure, with the honesty about its
// own coverage that makes it readable.
//
// Enabled and Source exist because this is the one thing in konfig depending on
// an external service: a report with Enabled false is not a clean fleet, it is
// no answer, and a page that could not tell those apart would be the worst
// possible version of this feature. Source names where the data came from so a
// relayed verdict is never mistaken for konfig's own, and Error is why a lookup
// could not be completed. InventoriedHosts against TotalHosts keeps the
// coverage on the page: an answer covering nine of a thousand hosts is not a
// statement about the fleet. OldestCollected is when the stalest inventory in
// the answer was taken.
type VulnerabilityReport struct {
	Enabled          bool   `json:"enabled"`
	Source           string `json:"source,omitempty"`
	Error            string `json:"error,omitempty"`
	InventoriedHosts int    `json:"inventoried_hosts"`
	TotalHosts       int    `json:"total_hosts"`
	OldestCollected  string `json:"oldest_collected,omitempty"`

	Vulnerabilities []Vulnerability `json:"vulnerabilities"`
}
