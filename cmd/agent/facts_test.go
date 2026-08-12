package main

import (
	"testing"
	"time"
)

func TestParseFacts(t *testing.T) {

	cases := []struct {
		name  string
		input string
		want  map[string]string
	}{
		{"comma separated", "role=web,env=prod", map[string]string{"role": "web", "env": "prod"}},
		{"newline separated", "role=web\nenv=prod\n", map[string]string{"role": "web", "env": "prod"}},
		{"trims spaces", " role = web , env = prod ", map[string]string{"role": "web", "env": "prod"}},
		{"skips entries without a key", "=orphan,role=web", map[string]string{"role": "web"}},
		{"empty", "", map[string]string{}},
	}

	for _, testCase := range cases {
		got := parseFacts(testCase.input)

		if len(got) != len(testCase.want) {
			t.Errorf("%s: got %d facts, want %d (%v)", testCase.name, len(got), len(testCase.want), got)
			continue
		}
		for key, value := range testCase.want {
			if got[key] != value {
				t.Errorf("%s: fact %q = %q, want %q", testCase.name, key, got[key], value)
			}
		}
	}
}

func TestParseOSRelease(t *testing.T) {

	content := `NAME="Debian GNU/Linux"
ID=debian
VERSION_ID="12"
VERSION="12 (bookworm)"
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
`
	id, version := parseOSRelease(content)
	if id != "debian" {
		t.Errorf("id = %q, want debian", id)
	}
	if version != "12" {
		t.Errorf("version = %q, want 12", version)
	}

	// Alpine has no VERSION_ID quotes and a bare ID.
	id, version = parseOSRelease("ID=alpine\nVERSION_ID=3.20.0\n")
	if id != "alpine" || version != "3.20.0" {
		t.Errorf("alpine parse = (%q, %q), want (alpine, 3.20.0)", id, version)
	}

	if id, _ := parseOSRelease(""); id != "" {
		t.Errorf("empty content id = %q, want empty", id)
	}
}

func TestHumanizeKiB(t *testing.T) {
	cases := map[int64]string{
		512:      "512 KiB",  // stays in KiB
		2048:     "2 MiB",    // whole MiB
		16333764: "15.6 GiB", // a "16 GB" host reports ~15.6 GiB
		1048576:  "1 GiB",    // exactly 1 GiB
		131072:   "128 MiB",  // small container
	}
	for kib, want := range cases {
		if got := humanizeKiB(kib); got != want {
			t.Errorf("humanizeKiB(%d) = %q, want %q", kib, got, want)
		}
	}
}

func TestHeartbeatDelay(t *testing.T) {
	// Every delay must fall in [interval, interval+jitter); across many draws we
	// should also see spread (not a constant), so the fleet actually desyncs.
	seen := map[time.Duration]bool{}
	for i := 0; i < 200; i++ {
		d := heartbeatDelay()
		if d < heartbeatInterval || d >= heartbeatInterval+heartbeatJitter {
			t.Fatalf("heartbeatDelay() = %v, want in [%v, %v)", d, heartbeatInterval, heartbeatInterval+heartbeatJitter)
		}
		seen[d] = true
	}
	if len(seen) < 10 {
		t.Errorf("heartbeatDelay produced only %d distinct values; not spreading load", len(seen))
	}
}
