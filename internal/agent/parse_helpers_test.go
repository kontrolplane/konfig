package agent

import "testing"

func TestMountsContain(t *testing.T) {

	mounts := "proc /proc proc rw 0 0\n/dev/sdb1 /mnt/data ext4 rw 0 0\n"

	if !mountsContain(mounts, "/mnt/data") {
		t.Error("expected /mnt/data to be reported as mounted")
	}
	if mountsContain(mounts, "/mnt/other") {
		t.Error("did not expect /mnt/other to be mounted")
	}
}

// TestModulesContain checks module lookup, including that dashes normalise to
// underscores.
func TestModulesContain(t *testing.T) {

	modules := "br_netfilter 32768 0 - Live 0x0\noverlay 155648 1 - Live 0x0\n"

	if !modulesContain(modules, "br_netfilter") {
		t.Error("expected br_netfilter to be loaded")
	}
	if !modulesContain(modules, "br-netfilter") {
		t.Error("expected br-netfilter (dash form) to match br_netfilter")
	}
	if modulesContain(modules, "nf_tables") {
		t.Error("did not expect nf_tables to be loaded")
	}
}

func TestNormalizeSpace(t *testing.T) {

	if normalizeSpace("1\t2   3") != "1 2 3" {
		t.Errorf("normalizeSpace = %q, want %q", normalizeSpace("1\t2   3"), "1 2 3")
	}
}
