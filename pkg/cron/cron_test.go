package cron

import (
	"testing"
	"time"
)

// TestParseErrors covers the spellings Parse must refuse: an empty expression,
// four and six fields, a minute, hour, day-of-month or month out of range, a
// zero step, a reversed range, and a field that is not a number.
func TestParseErrors(t *testing.T) {
	invalid := []string{
		"",
		"* * * *",
		"* * * * * *",
		"60 * * * *",
		"* 24 * * *",
		"* * 0 * *",
		"* * * 13 *",
		"*/0 * * * *",
		"5-1 * * * *",
		"abc * * * *",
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

// TestMatch covers the ordinary expressions - every minute, a fixed hour, a
// quarter-hour step, the first of the month - and the times just outside each
// of them.
func TestMatch(t *testing.T) {
	cases := []struct {
		spec string
		when string
		want bool
	}{
		{"* * * * *", "2026-07-11 13:37", true},
		{"0 3 * * *", "2026-07-11 03:00", true},
		{"0 3 * * *", "2026-07-11 03:01", false},
		{"0 3 * * *", "2026-07-11 04:00", false},
		{"*/15 * * * *", "2026-07-11 10:30", true},
		{"*/15 * * * *", "2026-07-11 10:31", false},
		{"30 2 * * *", "2026-07-11 02:30", true},
		{"0 0 1 * *", "2026-07-01 00:00", true},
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

// TestMatchDayOfWeek checks weekday matching against known dates: 2026-07-11
// is a Saturday, 2026-07-12 a Sunday and 2026-07-13 a Monday. Sunday is
// equivalent as 0 and as 7.
func TestMatchDayOfWeek(t *testing.T) {
	schedule, err := Parse("0 9 * * 1")
	if err != nil {
		t.Fatal(err)
	}
	if schedule.Match(at(t, "2026-07-11 09:00")) {
		t.Error("Monday schedule matched a Saturday")
	}
	if !schedule.Match(at(t, "2026-07-13 09:00")) {
		t.Error("Monday schedule did not match a Monday")
	}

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
// The cases are Monday the 13th, where both match; a Monday that is not the
// 13th; and a Tuesday the 7th, where neither does.
func TestMatchDomDowOr(t *testing.T) {
	schedule, err := Parse("0 0 13 * 1")
	if err != nil {
		t.Fatal(err)
	}
	if !schedule.Match(at(t, "2026-07-13 00:00")) {
		t.Error("did not match the 13th")
	}
	if !schedule.Match(at(t, "2026-07-06 00:00")) {
		t.Error("did not match a Monday via the OR rule")
	}
	if schedule.Match(at(t, "2026-07-07 00:00")) {
		t.Error("matched a day that is neither the 13th nor a Monday")
	}
}
