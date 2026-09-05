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

// TestDpkgStatusInstalled covers the dpkg status lines that do and do not mean
// installed: the "un" state and an interrupted install both exit 0 without the
// package being present, and a package dpkg has never heard of reports nothing.
func TestDpkgStatusInstalled(t *testing.T) {
	cases := map[string]bool{
		"install ok installed":       true,
		"install ok installed\n":     true,
		"unknown ok not-installed":   false,
		"deinstall ok config-files":  false,
		"install ok unpacked":        false,
		"install ok half-configured": false,
		"":                           false,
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
// The cases cover a Debian and an rpm release suffix, a dpkg epoch the
// declaration did carry and one it did not, a longer version that is not a
// release suffix, whitespace on both sides, nothing installed against a pin,
// and no pin at all - where being installed is enough.
func TestVersionSatisfied(t *testing.T) {
	cases := []struct {
		installed string
		declared  string
		want      bool
	}{
		{"1.24.0", "1.24.0", true},
		{"1.24.0-1~deb12u1", "1.24.0", true},
		{"1.24.0-1.el9", "1.24.0", true},
		{"1:2.4.1-3", "2.4.1", true},
		{"1:2.4.1-3", "1:2.4.1", true},
		{"1.24.0-1~deb12u1", "1.24.0-1~deb12u1", true},
		{"1.24.05", "1.24.0", false},
		{"1.24.0", "1.24.1", false},
		{"2.1.0", "1.24.0", false},
		{" 1.24.0 ", "1.24.0", true},
		{"1.24.0", " 1.24.0 ", true},
		{"", "1.24.0", false},
		{"1.24.0", "", true},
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
//
// No version declared: the bare name, never a dangling separator.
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
		if got := manager.target("nginx", ""); got != "nginx" {
			t.Errorf("%s unpinned target = %q, want %q", manager.binary, got, "nginx")
		}
		if got := manager.target("nginx", "  "); got != "nginx" {
			t.Errorf("%s blank-version target = %q, want %q", manager.binary, got, "nginx")
		}
	}
}
