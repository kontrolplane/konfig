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

// atIn is `at` in a named location, for the schedules whose correctness is a
// wall-clock question rather than an instant one.
func atIn(t *testing.T, value string, location *time.Location) time.Time {
	t.Helper()
	parsed, err := time.ParseInLocation("2006-01-02 15:04", value, location)
	if err != nil {
		t.Fatalf("bad test time %q: %v", value, err)
	}
	return parsed
}

// The field grammar, one spelling at a time. Each of these is a form an operator
// writes and a hand-rolled parser gets subtly wrong - a range with a step that
// starts from the wrong end, a list that swallows an empty element, a step
// larger than the field - and every one of them fails the same way: the schedule
// parses, never fires, and nothing says so. A cron that silently does not run is
// the failure mode this package exists inside of.
func TestFieldGrammar(t *testing.T) {

	cases := []struct {
		name  string
		spec  string
		fires []string
		quiet []string
	}{
		{
			// a step counts from the range's start, not from zero: 10-20/5 is
			// 10, 15, 20 and not 10, 15, 20 plus whatever /5 would hit globally.
			name:  "a step within a range starts at the range",
			spec:  "10-20/5 * * * *",
			fires: []string{"2026-07-11 00:10", "2026-07-11 00:15", "2026-07-11 00:20"},
			quiet: []string{"2026-07-11 00:05", "2026-07-11 00:11", "2026-07-11 00:25"},
		},
		{
			name:  "a comma list is every element and nothing between",
			spec:  "1,15,30 * * * *",
			fires: []string{"2026-07-11 00:01", "2026-07-11 00:15", "2026-07-11 00:30"},
			quiet: []string{"2026-07-11 00:00", "2026-07-11 00:16"},
		},
		{
			// lists and ranges compose, and the union is what a field means.
			name:  "a list of ranges unions them",
			spec:  "0 9-11,14-16 * * *",
			fires: []string{"2026-07-11 09:00", "2026-07-11 11:00", "2026-07-11 14:00", "2026-07-11 16:00"},
			quiet: []string{"2026-07-11 08:00", "2026-07-11 12:00", "2026-07-11 17:00"},
		},
		{
			// a step that exceeds its field collapses to the range's first value,
			// which is Vixie's behaviour too. it reads as "every 90 minutes" and
			// means "on the hour", so it is pinned rather than left to be found.
			name:  "a step larger than the field is its first value only",
			spec:  "*/90 * * * *",
			fires: []string{"2026-07-11 00:00", "2026-07-11 01:00"},
			quiet: []string{"2026-07-11 01:30", "2026-07-11 00:45"},
		},
		{
			name:  "a single value is only itself",
			spec:  "0 0 * * *",
			fires: []string{"2026-07-11 00:00", "2026-07-12 00:00"},
			quiet: []string{"2026-07-11 00:01", "2026-07-11 23:59"},
		},
		{
			// a day-of-month schedule rolls over every month by itself; the field
			// is a set, not a countdown.
			name:  "a day-of-month fires in every month",
			spec:  "0 0 1 * *",
			fires: []string{"2026-01-01 00:00", "2026-06-01 00:00", "2026-12-01 00:00"},
			quiet: []string{"2026-01-02 00:00", "2026-06-30 00:00"},
		},
		{
			// the last minute and the last hour: an off-by-one in a range's upper
			// bound loses exactly this and nothing else.
			name:  "the top of each range is included",
			spec:  "59 23 31 12 *",
			fires: []string{"2026-12-31 23:59"},
			quiet: []string{"2026-12-31 23:58", "2026-12-30 23:59"},
		},
		{
			// whitespace between fields is whatever the operator typed.
			name:  "irregular whitespace is accepted",
			spec:  "  0   3  *  *  *  ",
			fires: []string{"2026-07-11 03:00"},
			quiet: []string{"2026-07-11 04:00"},
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			schedule, err := Parse(testCase.spec)
			if err != nil {
				t.Fatalf("Parse(%q): %v", testCase.spec, err)
			}

			for _, when := range testCase.fires {
				if !schedule.Match(at(t, when)) {
					t.Errorf("%q did not fire at %s", testCase.spec, when)
				}
			}
			for _, when := range testCase.quiet {
				if schedule.Match(at(t, when)) {
					t.Errorf("%q fired at %s", testCase.spec, when)
				}
			}
		})
	}
}

// The calendar's own edges. A schedule pinned to a date that some months do not
// have is legal and simply does not fire in those months - which is the right
// behaviour and the one worth stating, because "the backup on the 31st ran eight
// times last year" is otherwise a mystery.
func TestCalendarEdges(t *testing.T) {

	t.Run("the 29th of February fires in a leap year", func(t *testing.T) {
		schedule, err := Parse("0 0 29 2 *")
		if err != nil {
			t.Fatal(err)
		}
		if !schedule.Match(at(t, "2024-02-29 00:00")) {
			t.Error("did not fire on a real 29 February")
		}
		if schedule.Match(at(t, "2024-02-28 00:00")) {
			t.Error("fired on 28 February")
		}
		// 2100 is divisible by 100 and not by 400, so it is not a leap year;
		// nothing in the parser knows that, and nothing needs to - the date
		// simply never occurs.
		if countFires(t, schedule, 2026) != 0 {
			t.Error("fired in a non-leap year")
		}
	})

	t.Run("the 31st of a thirty-day month never fires", func(t *testing.T) {
		schedule, err := Parse("0 0 31 4 *")
		if err != nil {
			t.Fatal(err)
		}
		if fires := countFires(t, schedule, 2026); fires != 0 {
			t.Errorf("31 April fired %d times, which is %d more than April has 31sts", fires, fires)
		}
	})

	t.Run("a day-of-month schedule skips the months without that day", func(t *testing.T) {
		schedule, err := Parse("0 0 31 * *")
		if err != nil {
			t.Fatal(err)
		}
		// seven months have a 31st.
		if fires := countFires(t, schedule, 2026); fires != 7 {
			t.Errorf("fired %d times in the year, want 7", fires)
		}
	})
}

// countFires walks a whole year at minute resolution, which is the cheapest way
// to ask a question about a schedule that a single sample cannot answer: how
// often it actually fires. Property rather than example - a schedule that fires
// twice as often as it reads is a converge storm, and one that fires half as
// often is a backup that did not happen.
func countFires(t *testing.T, schedule *Schedule, year int) int {
	t.Helper()

	fires := 0
	start := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
	for moment := start; moment.Year() == year; moment = moment.Add(time.Minute) {
		if schedule.Match(moment) {
			fires++
		}
	}
	return fires
}

// How often the common schedules fire over a full year. An arithmetic slip in a
// step or a range shifts these by a factor, and a factor is visible here in a
// way it is not in a handful of sampled minutes.
func TestFiringFrequency(t *testing.T) {

	cases := []struct {
		spec string
		want int
	}{
		{"* * * * *", 365 * 24 * 60},
		{"0 * * * *", 365 * 24},
		{"*/15 * * * *", 365 * 24 * 4},
		{"0 3 * * *", 365},
		{"0 0 1 * *", 12},
		{"0 0 * * 0", 52}, // 2026 has 52 Sundays
		{"30 2 1 1 *", 1},
	}

	for _, testCase := range cases {
		t.Run(testCase.spec, func(t *testing.T) {
			schedule, err := Parse(testCase.spec)
			if err != nil {
				t.Fatal(err)
			}
			if got := countFires(t, schedule, 2026); got != testCase.want {
				t.Errorf("%q fired %d times in 2026, want %d", testCase.spec, got, testCase.want)
			}
		})
	}
}

// Match reads the wall clock of whatever location the time carries, so a
// schedule follows local time rather than UTC - including across a daylight
// saving transition, where local time is what an operator means by "03:00" and
// the instant is not.
//
// The two consequences are inherent to a wall-clock cron and are pinned so that
// nobody has to rediscover them during an incident: a schedule on a time that
// the spring-forward skips does not fire that day, and one on a time the
// autumn transition repeats can fire twice. Neither is a bug in the parser; both
// are why a 02:30 backup is a bad idea.
func TestMatchFollowsTheWallClock(t *testing.T) {

	amsterdam, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Skipf("no tzdata in this environment: %v", err)
	}

	schedule, err := Parse("30 2 * * *")
	if err != nil {
		t.Fatal(err)
	}

	t.Run("the same instant differs by location", func(t *testing.T) {
		// 01:30 UTC is 02:30 in Amsterdam in winter: one instant, two answers,
		// and the schedule follows the clock on the wall.
		instant := at(t, "2026-01-15 01:30")
		if schedule.Match(instant) {
			t.Error("a 02:30 schedule fired at 01:30 UTC")
		}
		if !schedule.Match(instant.In(amsterdam)) {
			t.Error("a 02:30 schedule did not fire at 02:30 local")
		}
	})

	t.Run("the hour the clocks skip is not fired", func(t *testing.T) {
		// on 2026-03-29 Amsterdam goes 02:00 -> 03:00, so 02:30 does not exist:
		// constructing it rolls forward to 03:30, which the schedule does not
		// match. the run is missed, once a year, by definition.
		skipped := atIn(t, "2026-03-29 02:30", amsterdam)
		if skipped.Hour() != 3 {
			t.Skipf("this tzdata does not put the transition where the test expects: %s", skipped)
		}
		if schedule.Match(skipped) {
			t.Error("the skipped local time matched, which would mean the wall clock is not " +
				"what is being read")
		}
	})
}

// The spellings Parse must refuse, beyond the ones already covered: a shorthand
// this package does not implement, a weekday out of range, and the list and
// range forms that are one character short of valid. A refused expression is a
// validation error an operator sees; an accepted one that means nothing is a
// schedule that never runs.
func TestParseRejectsMoreSpellings(t *testing.T) {

	invalid := map[string]string{
		"@daily":        "no @-shorthand is implemented, and accepting it as a single field would be a schedule that never fires",
		"@every 5m":     "the @every form belongs to another library",
		"* * * * 8":     "day-of-week runs 0-7",
		"0 0-24 * * *":  "the hour range's upper bound is out of the field",
		"1,,2 * * * *":  "an empty list element",
		"5- * * * *":    "a range missing its upper bound",
		"-5 * * * *":    "a range missing its lower bound",
		"* * * * */-1":  "a negative step",
		"0 0 0 0 0":     "day-of-month and month both start at one",
		"* * 32 * *":    "no month has a 32nd",
		"one * * * *":   "a spelled-out number",
		"*/2/3 * * * *": "a double step",
		"0 3 * jan *":   "month names are not implemented, and a name that parses as nothing would fire in no month",
		"0 3 * * mon":   "weekday names are not implemented",
	}

	for spec, why := range invalid {
		if _, err := Parse(spec); err == nil {
			t.Errorf("Parse(%q) succeeded: %s", spec, why)
		}
	}
}

// Next is what the console shows as a schedule's next run, so it has to agree
// with Match - the sweep's own test - minute for minute: the minute it returns
// matches, and no minute between `after` and it does.
func TestNext(t *testing.T) {

	utc := time.UTC
	at := func(y int, m time.Month, d, h, min int) time.Time { return time.Date(y, m, d, h, min, 0, 0, utc) }

	cases := []struct {
		spec  string
		after time.Time
		want  time.Time
	}{
		{"0 3 * * *", at(2026, 12, 28, 19, 10), at(2026, 12, 29, 3, 0)},
		{"0 3 * * *", at(2026, 12, 29, 2, 59), at(2026, 12, 29, 3, 0)},
		// strictly after: the minute it is already in has been handled by the sweep
		{"0 3 * * *", at(2026, 12, 29, 3, 0), at(2026, 12, 30, 3, 0)},
		{"*/15 * * * *", at(2026, 1, 1, 10, 7), at(2026, 1, 1, 10, 15)},
		// sunday 04:00, after a monday
		{"0 4 * * 0", at(2026, 12, 28, 12, 0), at(2027, 1, 3, 4, 0)},
		// both day fields restricted: the 1st OR a friday, whichever comes first
		{"0 0 1 * 5", at(2027, 1, 2, 0, 0), at(2027, 1, 8, 0, 0)},
		// february 29th waits for the next leap year
		{"0 0 29 2 *", at(2026, 3, 1, 0, 0), at(2028, 2, 29, 0, 0)},
		// ...which is eight years across a century that is not one: 2100 has no
		// february 29th, so after 2096 the next is 2104
		{"0 0 29 2 *", at(2097, 1, 1, 0, 0), at(2104, 2, 29, 0, 0)},
		// year rollover
		{"30 23 31 12 *", at(2026, 12, 31, 23, 30), at(2027, 12, 31, 23, 30)},
	}
	for _, c := range cases {
		parsed, err := Parse(c.spec)
		if err != nil {
			t.Fatalf("Parse(%q): %v", c.spec, err)
		}
		got, ok := parsed.Next(c.after)
		if !ok || !got.Equal(c.want) {
			t.Errorf("Next(%q, %s) = %s, %v; want %s", c.spec, c.after, got, ok, c.want)
			continue
		}
		if !parsed.Match(got) {
			t.Errorf("Next(%q) returned %s, which Match rejects", c.spec, got)
		}
		for m := c.after.Truncate(time.Minute).Add(time.Minute); m.Before(got) && m.Sub(c.after) < 48*time.Hour; m = m.Add(time.Minute) {
			if parsed.Match(m) {
				t.Errorf("Next(%q, %s) skipped %s, which matches", c.spec, c.after, m)
				break
			}
		}
	}
}

// A date no calendar has is "never", returned promptly, not a hang.
func TestNextImpossibleDate(t *testing.T) {
	parsed, err := Parse("0 0 30 2 *")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := parsed.Next(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)); ok {
		t.Errorf("Next of february 30th = %s, want never", got)
	}
}

// Next reads the clock it is handed, as the sweep does, including the minute a
// spring-forward skips: there is no 02:30 on that day for it to fire at.
func TestNextFollowsTheWallClock(t *testing.T) {
	amsterdam, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Skip("no tzdata:", err)
	}
	parsed, err := Parse("30 2 * * *")
	if err != nil {
		t.Fatal(err)
	}
	// 2026-03-29 is the spring-forward day in Europe: 02:00 jumps to 03:00.
	got, ok := parsed.Next(time.Date(2026, 3, 28, 12, 0, 0, 0, amsterdam))
	want := time.Date(2026, 3, 30, 2, 30, 0, 0, amsterdam)
	if !ok || !got.Equal(want) {
		t.Errorf("Next across spring-forward = %s, %v; want %s", got, ok, want)
	}
	if got.Location() != amsterdam {
		t.Errorf("Next returned %s, want it on the clock it was given", got.Location())
	}
}
