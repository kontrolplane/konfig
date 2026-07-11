package cron

import (
	"testing"
	"time"
)

func TestParseErrors(t *testing.T) {
	invalid := []string{
		"",            // empty
		"* * * *",     // 4 fields
		"* * * * * *", // 6 fields
		"60 * * * *",  // minute out of range
		"* 24 * * *",  // hour out of range
		"* * 0 * *",   // dom below range
		"* * * 13 *",  // month out of range
		"*/0 * * * *", // zero step
		"5-1 * * * *", // reversed range
		"abc * * * *", // not a number
	}
	for _, spec := range invalid {
		if _, err := Parse(spec); err == nil {
			t.Errorf("Parse(%q) succeeded, want error", spec)
		}
	}
}

func at(t *testing.T, value string) time.Time {
	t.Helper()
	parsed, err := time.Parse("2006-01-02 15:04", value)
	if err != nil {
		t.Fatalf("bad test time %q: %v", value, err)
	}
	return parsed
}

func TestMatch(t *testing.T) {
	cases := []struct {
		spec string
		when string
		want bool
	}{
		{"* * * * *", "2026-07-11 13:37", true},     // every minute
		{"0 3 * * *", "2026-07-11 03:00", true},     // 3am
		{"0 3 * * *", "2026-07-11 03:01", false},    // not 3:01
		{"0 3 * * *", "2026-07-11 04:00", false},    // not 4am
		{"*/15 * * * *", "2026-07-11 10:30", true},  // quarter hour
		{"*/15 * * * *", "2026-07-11 10:31", false}, // not a quarter
		{"30 2 * * *", "2026-07-11 02:30", true},
		{"0 0 1 * *", "2026-07-01 00:00", true}, // first of month
		{"0 0 1 * *", "2026-07-02 00:00", false},
	}
	for _, c := range cases {
		schedule, err := Parse(c.spec)
		if err != nil {
			t.Fatalf("Parse(%q): %v", c.spec, err)
		}
		if got := schedule.Match(at(t, c.when)); got != c.want {
			t.Errorf("Parse(%q).Match(%q) = %v, want %v", c.spec, c.when, got, c.want)
		}
	}
}

func TestMatchDayOfWeek(t *testing.T) {
	// 2026-07-11 is a Saturday (weekday 6); 2026-07-13 is a Monday (1).
	schedule, err := Parse("0 9 * * 1") // 9am on Mondays
	if err != nil {
		t.Fatal(err)
	}
	if schedule.Match(at(t, "2026-07-11 09:00")) {
		t.Error("Monday schedule matched a Saturday")
	}
	if !schedule.Match(at(t, "2026-07-13 09:00")) {
		t.Error("Monday schedule did not match a Monday")
	}

	// Sunday as 0 and as 7 are equivalent. 2026-07-12 is a Sunday.
	for _, spec := range []string{"0 0 * * 0", "0 0 * * 7"} {
		s, err := Parse(spec)
		if err != nil {
			t.Fatalf("Parse(%q): %v", spec, err)
		}
		if !s.Match(at(t, "2026-07-12 00:00")) {
			t.Errorf("%q did not match Sunday", spec)
		}
	}
}

// When both dom and dow are restricted, either matching fires (Vixie rule).
func TestMatchDomDowOr(t *testing.T) {
	schedule, err := Parse("0 0 13 * 1") // the 13th OR any Monday
	if err != nil {
		t.Fatal(err)
	}
	if !schedule.Match(at(t, "2026-07-13 00:00")) { // Monday the 13th — both
		t.Error("did not match the 13th")
	}
	if !schedule.Match(at(t, "2026-07-06 00:00")) { // a Monday, not the 13th
		t.Error("did not match a Monday via the OR rule")
	}
	if schedule.Match(at(t, "2026-07-07 00:00")) { // Tuesday the 7th — neither
		t.Error("matched a day that is neither the 13th nor a Monday")
	}
}
