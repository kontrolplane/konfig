package main

import "testing"

// TestSelectServiceManager covers the systemd-booted gate: systemctl is used
// only when systemd is the running init, otherwise the SysV service fallback
// wins even though systemctl is on PATH.
func TestSelectServiceManager(t *testing.T) {
	// A Debian host/container ships systemctl and the SysV service command.
	debian := func(m serviceManager) bool {
		return m == serviceManagerSystemd || m == serviceManagerSysV
	}
	onlySystemd := func(m serviceManager) bool { return m == serviceManagerSystemd }

	cases := []struct {
		name   string
		onPath func(serviceManager) bool
		booted bool
		want   serviceManager
		wantOk bool
	}{
		{"systemd booted wins", debian, true, serviceManagerSystemd, true},
		{"systemd not booted falls back to sysv", debian, false, serviceManagerSysV, true},
		{"only systemctl but not booted: nothing usable", onlySystemd, false, "", false},
		{"only systemctl and booted", onlySystemd, true, serviceManagerSystemd, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := selectServiceManager(tc.onPath, tc.booted)
			if got != tc.want || ok != tc.wantOk {
				t.Errorf("got (%q, %v), want (%q, %v)", got, ok, tc.want, tc.wantOk)
			}
		})
	}
}
