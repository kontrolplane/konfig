package agent

import (
	"testing"
)

// Every parser here is fed the format its tool actually prints. A parser that
// drops a package reports a host as not exposed to something it is exposed to,
// and one that mangles a name matches no advisory at all - both fail silently,
// which is why the fixtures are real output rather than tidied output.

// dpkg's Status field is three words, and only the third says whether the files
// are on disk. A purged package is still listed, with its version.
const dpkgOutput = "install ok installed\tlibc6\t2.36-9+deb12u4\n" +
	"install ok installed\topenssl\t3.0.11-1~deb12u2\n" +
	"deinstall ok config-files\tnano\t7.2-1\n" +
	"install ok half-configured\tpostfix\t3.7.6-0\n" +
	"unknown ok not-installed\tapache2\t\n"

// TestParsingADpkgInventory checks a purged package is not counted: dpkg
// remembers its name and version, and counting it reports a host as running
// software it removed.
func TestParsingADpkgInventory(t *testing.T) {

	rows := parseDpkgInventory(dpkgOutput)

	if len(rows) != 2 {
		t.Fatalf("got %d packages, want the 2 that are actually installed: %v", len(rows), rows)
	}
	if rows[0]["package"] != "libc6" || rows[0]["version"] != "2.36-9+deb12u4" {
		t.Errorf("unexpected first row: %v", rows[0])
	}

	for _, row := range rows {
		if row["package"] == "nano" {
			t.Error("a purged package (deinstall ok config-files) was reported as installed")
		}
		if row["package"] == "postfix" {
			t.Error("a half-configured package was reported as installed: its files are not in place")
		}
	}
}

// TestParsingAnRpmInventory checks epoch handling. rpm prints the literal
// "(none)" for a package with no epoch, and an advisory comparison expects the
// epoch omitted rather than spelled that way, while a real epoch is part of the
// version and must survive.
func TestParsingAnRpmInventory(t *testing.T) {

	rows := parseRpmInventory("bash\t(none):5.2.15-5.el9\nkernel\t1:5.14.0-362.el9\n\n")

	if len(rows) != 2 {
		t.Fatalf("got %d packages, want 2: %v", len(rows), rows)
	}
	if rows[0]["version"] != "5.2.15-5.el9" {
		t.Errorf("an absent epoch was not stripped: %q", rows[0]["version"])
	}
	if rows[1]["version"] != "1:5.14.0-362.el9" {
		t.Errorf("a real epoch was lost: %q", rows[1]["version"])
	}
}

// apk prints "name-version-release" with no separator of its own, and a name may
// contain dashes. Getting the split wrong renames every such package.
func TestParsingAnApkInventory(t *testing.T) {

	rows := parseApkInventory("busybox-1.36.1-r5\npy3-setuptools-68.0.0-r0\nmusl-1.2.4-r2\n\n")

	if len(rows) != 3 {
		t.Fatalf("got %d packages, want 3: %v", len(rows), rows)
	}

	byName := map[string]string{}
	for _, row := range rows {
		byName[row["package"]] = row["version"]
	}
	if byName["py3-setuptools"] != "68.0.0-r0" {
		t.Errorf("a name with a dash in it was split wrong: %v", byName)
	}
	if byName["busybox"] != "1.36.1-r5" {
		t.Errorf("unexpected busybox version: %v", byName)
	}
}

func TestApkEntriesThatAreNotPackages(t *testing.T) {

	for _, entry := range []string{"", "busybox", "busybox-1.36.1", "-r5"} {
		if _, _, ok := splitApkPackage(entry); ok {
			t.Errorf("%q was read as a package", entry)
		}
	}
}

// The ecosystem is what an advisory is published against, and a wrong one is a
// confidently wrong verdict about whether a host is exposed - a Debian advisory
// matched against an Ubuntu version number would be worse than no answer.
// Debian and the rpm family publish per major release, Ubuntu's own version is
// the release, and Alpine keys on the minor series rather than the patch
// release the host reports. A distribution konfig has no mapping for reports
// nothing, so the controlplane treats it as "cannot match" rather than
// guessing, and a known distribution with no version is equally unmatchable: a
// half-named ecosystem matches nothing while looking like a mapping that
// exists.
func TestTheEcosystemIsSpelledTheWayAdvisoriesAre(t *testing.T) {

	cases := []struct {
		id, version, want string
	}{
		{"debian", "12.4", "Debian:12"},
		{"rocky", "9.3", "Rocky Linux:9"},
		{"almalinux", "9.3", "AlmaLinux:9"},
		{"rhel", "9.3", "Red Hat:9"},
		{"ubuntu", "22.04", "Ubuntu:22.04"},
		{"alpine", "3.19.1", "Alpine:v3.19"},
		{"alpine", "3.19", "Alpine:v3.19"},
		{"gentoo", "2.14", ""},
		{"arch", "", ""},
		{"debian", "", ""},
	}

	for _, c := range cases {
		got := ecosystemFor(c.id, c.version)
		if got != c.want {
			t.Errorf("%s %s => %q, want %q", c.id, c.version, got, c.want)
		}
	}
}
