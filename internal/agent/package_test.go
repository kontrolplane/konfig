package agent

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

// TestVersionSatisfied covers what a declared version accepts. The release
// suffix and the dpkg epoch belong to the packager, not the declaration, so a
// pin that ignores them still has to converge as satisfied: getting this wrong
// reinstalls the package on every converge forever.
func TestVersionSatisfied(t *testing.T) {
	cases := []struct {
		installed string
		declared  string
		want      bool
	}{
		{"1.24.0", "1.24.0", true},
		{"1.24.0-1~deb12u1", "1.24.0", true}, // debian release suffix
		{"1.24.0-1.el9", "1.24.0", true},     // rpm release suffix
		{"1:2.4.1-3", "2.4.1", true},         // dpkg epoch the declaration did not carry
		{"1:2.4.1-3", "1:2.4.1", true},       // ... and one that did
		{"1.24.0-1~deb12u1", "1.24.0-1~deb12u1", true},
		{"1.24.05", "1.24.0", false}, // a longer version, not a release suffix
		{"1.24.0", "1.24.1", false},
		{"2.1.0", "1.24.0", false},
		{" 1.24.0 ", "1.24.0", true}, // trimmed on both sides
		{"1.24.0", " 1.24.0 ", true},
		{"", "1.24.0", false}, // nothing installed satisfies a pin
		{"1.24.0", "", true},  // no pin: installed at all is enough
		{"", "", false},
	}

	for _, tc := range cases {
		if got := versionSatisfied(tc.installed, tc.declared); got != tc.want {
			t.Errorf("versionSatisfied(%q, %q) = %v, want %v", tc.installed, tc.declared, got, tc.want)
		}
	}
}

// TestPackageTarget covers how each manager spells a pin, which is the argument
// an install is actually run with.
func TestPackageTarget(t *testing.T) {
	want := map[string]string{
		"apk":     "nginx=1.24.0",
		"apt-get": "nginx=1.24.0",
		"dnf":     "nginx-1.24.0",
		"yum":     "nginx-1.24.0",
	}

	for _, manager := range packageManagers {
		expected, known := want[manager.binary]
		if !known {
			t.Errorf("unexpected package manager %q", manager.binary)
			continue
		}
		if got := manager.target("nginx", "1.24.0"); got != expected {
			t.Errorf("%s target = %q, want %q", manager.binary, got, expected)
		}
		// No version declared: the bare name, never a dangling separator.
		if got := manager.target("nginx", ""); got != "nginx" {
			t.Errorf("%s unpinned target = %q, want %q", manager.binary, got, "nginx")
		}
		if got := manager.target("nginx", "  "); got != "nginx" {
			t.Errorf("%s blank-version target = %q, want %q", manager.binary, got, "nginx")
		}
	}
}
