package agent

import (
	"fmt"
	"strings"
)

// The installed-package inventory, as a structured query.
//
// This is the half the fleet was missing. konfig knew which packages a document
// *declares* and reported nothing about what a host actually holds, so "which
// hosts have openssl 3.0.2" - and everything built on that question, advisory
// matching included - had no data to stand on.
//
// It is a `query` rather than a new mechanism, and that is the whole design. A
// query already rides every transport konfig has (NATS to an agent, the pushed
// applier to an ssh_host), is already dispatched by selector, already carries
// structured rows in the task's report field, and is already the one function a
// `member` can run because it changes nothing. An inventory that arrived through
// a channel of its own would have needed all of that again.
//
// It is deliberately *not* a fact. Facts ride every heartbeat and are matched by
// every selector: a two-thousand-entry package list in that path would be
// kilobytes per host six times a minute, and a selector language over it would be
// a query engine, which is exactly what the roadmap refused when it declined to
// embed osquery.

// queryPackages lists what the host has installed, one row per package.
//
// The ecosystem column is what makes the rows useful beyond a human reading
// them: an advisory is published against a distribution's own package set
// ("Debian:12", "Alpine:v3.19"), not against a bare name, and the same name means
// different code in two of them. It is computed here rather than at the
// controlplane because the host is the only place that knows what it is.
func queryPackages() ([]map[string]string, error) {

	manager, err := detectPackageManager()
	if err != nil {
		return nil, err
	}

	ecosystem := hostEcosystem()

	var output []byte
	var parse func(string) []map[string]string

	switch manager.binary {
	case "apt-get":
		// dpkg-query's own format, so nothing has to be guessed from column
		// alignment. `-W` lists every known package, and the Status field is what
		// separates installed from merely-configured-once: dpkg remembers a purged
		// package's name, and counting those as installed would report a fleet as
		// exposed through software it does not have.
		output, err = probeOutput("dpkg-query", "-W", "-f", "${Status}\\t${Package}\\t${Version}\\n")
		parse = parseDpkgInventory

	case "dnf", "yum":
		output, err = probeOutput("rpm", "-qa", "--qf", "%{NAME}\\t%{EPOCH}:%{VERSION}-%{RELEASE}\\n")
		parse = parseRpmInventory

	case "apk":
		output, err = probeOutput("apk", "info", "-v")
		parse = parseApkInventory

	default:
		return nil, fmt.Errorf("konfig cannot list packages with %s", manager.binary)
	}

	if err != nil {
		return nil, fmt.Errorf("listing installed packages: %w", err)
	}

	rows := parse(string(output))
	if len(rows) == 0 {
		// An empty inventory from a host that has a package manager is a probe that
		// failed quietly, and reporting it as "no packages" would read as a host
		// with nothing to patch. Say so instead.
		return nil, fmt.Errorf("%s reported no installed packages", manager.binary)
	}

	for _, row := range rows {
		row["ecosystem"] = ecosystem
	}

	return rows, nil
}

// hostEcosystem names the distribution's package set the way advisory data does.
//
// The spellings are OSV's, because that is what the controlplane matches against
// and a name it does not recognise is an unanswerable query rather than a wrong
// answer. A distribution konfig has no mapping for reports an empty ecosystem,
// which the controlplane treats as "cannot match" rather than guessing at the
// nearest one - a Debian advisory applied to an Ubuntu version number is a
// confidently wrong verdict about whether a host is exposed.
func hostEcosystem() string {
	id, version := osRelease()
	return ecosystemFor(id, version)
}

// ecosystemFor is the mapping itself, separated from reading os-release so the
// part that is easy to get wrong and impossible to see going wrong is testable
// without a host of each distribution.
func ecosystemFor(id, version string) string {

	switch id {
	case "debian":
		return joinEcosystem("Debian", majorVersion(version))
	case "ubuntu":
		return joinEcosystem("Ubuntu", version)
	case "alpine":
		// Alpine's advisories are keyed on the minor series ("v3.19"), not the
		// patch release the host reports ("3.19.1").
		return joinEcosystem("Alpine", "v"+minorSeries(version))
	case "rhel":
		return joinEcosystem("Red Hat", majorVersion(version))
	case "rocky":
		return joinEcosystem("Rocky Linux", majorVersion(version))
	case "almalinux":
		return joinEcosystem("AlmaLinux", majorVersion(version))
	case "sles", "opensuse-leap":
		return joinEcosystem("SUSE", version)
	default:
		return ""
	}
}

// joinEcosystem renders "<name>:<version>", or nothing at all when the version is
// unknown: a half-named ecosystem matches nothing and would look like a mapping
// that exists.
func joinEcosystem(name, version string) string {
	if version == "" {
		return ""
	}
	return name + ":" + version
}

// majorVersion takes "12.4" to "12".
func majorVersion(version string) string {
	major, _, _ := strings.Cut(version, ".")
	return major
}

// minorSeries takes "3.19.1" to "3.19", and leaves "3.19" alone.
func minorSeries(version string) string {
	parts := strings.Split(version, ".")
	if len(parts) < 2 {
		return version
	}
	return parts[0] + "." + parts[1]
}

// parseDpkgInventory reads `dpkg-query -W -f '${Status}\t${Package}\t${Version}\n'`.
//
// The Status field is three words - want, error, state - and only `installed` in
// the third means the files are on the host. `deinstall ok config-files` is a
// purged package dpkg still remembers, and counting it would report a host as
// running software it removed.
func parseDpkgInventory(output string) []map[string]string {

	rows := []map[string]string{}

	for _, line := range strings.Split(output, "\n") {
		fields := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(fields) < 3 {
			continue
		}

		status := strings.Fields(fields[0])
		if len(status) < 3 || status[2] != "installed" {
			continue
		}
		name, version := strings.TrimSpace(fields[1]), strings.TrimSpace(fields[2])
		if name == "" || version == "" {
			continue
		}
		// dpkg names an architecture-qualified package "libc6:amd64" in some
		// contexts; ${Package} is the bare name, so nothing to strip, but a
		// multi-arch host lists the same name twice with different versions and
		// both are genuinely installed.
		rows = append(rows, map[string]string{"package": name, "version": version})
	}

	return rows
}

// parseRpmInventory reads `rpm -qa --qf '%{NAME}\t%{EPOCH}:%{VERSION}-%{RELEASE}\n'`.
//
// rpm prints the literal "(none)" for a package with no epoch, which is most of
// them, and an advisory's version comparison expects the epoch omitted rather
// than spelled that way.
func parseRpmInventory(output string) []map[string]string {

	rows := []map[string]string{}

	for _, line := range strings.Split(output, "\n") {
		name, version, found := strings.Cut(strings.TrimSpace(line), "\t")
		if !found || name == "" {
			continue
		}
		version = strings.TrimPrefix(version, "(none):")
		if version == "" {
			continue
		}
		rows = append(rows, map[string]string{"package": name, "version": version})
	}

	return rows
}

// parseApkInventory reads `apk info -v`, which prints "name-version-rrelease" per
// line with no separator of its own.
//
// The name is everything before the last two dash-separated parts, because an
// apk package name may itself contain dashes ("py3-setuptools") and its release
// suffix is always "-r<n>".
func parseApkInventory(output string) []map[string]string {

	rows := []map[string]string{}

	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}

		name, version, ok := splitApkPackage(trimmed)
		if !ok {
			continue
		}
		rows = append(rows, map[string]string{"package": name, "version": version})
	}

	return rows
}

// splitApkPackage separates "py3-setuptools-68.0.0-r0" into its name and its
// version ("68.0.0-r0"). Split out because getting it wrong silently renames
// every package with a dash in it, and a renamed package matches no advisory at
// all.
func splitApkPackage(entry string) (string, string, bool) {

	// The release is the last dash-separated part and always starts with `r`, which
	// is what makes the name unambiguous even though a name may contain dashes.
	release := strings.LastIndex(entry, "-")
	if release < 0 || !strings.HasPrefix(entry[release+1:], "r") {
		return "", "", false
	}

	version := strings.LastIndex(entry[:release], "-")
	if version <= 0 {
		return "", "", false
	}

	return entry[:version], entry[version+1:], true
}
