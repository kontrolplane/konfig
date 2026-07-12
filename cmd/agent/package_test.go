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
