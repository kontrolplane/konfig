package main

import "testing"

// apt and apk must refresh the index before installing (minimal base images ship
// with empty package lists); dnf/yum refresh on demand and must not.
func TestPackageManagerRefresh(t *testing.T) {

	want := map[string]bool{
		"apk":     true,
		"apt-get": true,
		"dnf":     false,
		"yum":     false,
	}

	for _, manager := range packageManagers {
		expected, known := want[manager.binary]
		if !known {
			t.Errorf("unexpected package manager %q", manager.binary)
			continue
		}
		if got := len(manager.refresh) > 0; got != expected {
			t.Errorf("%s refresh = %v, want %v", manager.binary, got, expected)
		}
	}
}

func TestDpkgStatusInstalled(t *testing.T) {
	cases := map[string]bool{
		"install ok installed":       true,
		"install ok installed\n":     true,  // dpkg-query output has no newline, but be defensive
		"unknown ok not-installed":   false, // the "un" state that exits 0 but is not installed
		"deinstall ok config-files":  false,
		"install ok unpacked":        false, // interrupted install
		"install ok half-configured": false,
		"":                           false, // package unknown to dpkg
	}
	for status, want := range cases {
		if got := dpkgStatusInstalled(status); got != want {
			t.Errorf("dpkgStatusInstalled(%q) = %v, want %v", status, got, want)
		}
	}
}
