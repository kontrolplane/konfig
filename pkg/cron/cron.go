// Package cron parses and matches standard 5-field cron expressions
// (minute hour day-of-month month day-of-week) without any dependency.
package cron

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Schedule is a parsed cron expression.
type Schedule struct {
	minute  map[int]bool
	hour    map[int]bool
	dom     map[int]bool
	month   map[int]bool
	dow     map[int]bool
	domStar bool
	dowStar bool
}

// Parse compiles a 5-field cron expression: "minute hour dom month dow". Each
// field accepts `*`, `a`, `a-b`, `*/n`, `a-b/n`, and comma-separated lists.
// Day-of-week is 0-7 (0 and 7 are both Sunday).
func Parse(spec string) (*Schedule, error) {

	fields := strings.Fields(spec)
	if len(fields) != 5 {
		return nil, fmt.Errorf("cron expression %q must have 5 fields, got %d", spec, len(fields))
	}

	minute, err := parseField(fields[0], 0, 59)
	if err != nil {
		return nil, fmt.Errorf("minute field: %w", err)
	}
	hour, err := parseField(fields[1], 0, 23)
	if err != nil {
		return nil, fmt.Errorf("hour field: %w", err)
	}
	dom, err := parseField(fields[2], 1, 31)
	if err != nil {
		return nil, fmt.Errorf("day-of-month field: %w", err)
	}
	month, err := parseField(fields[3], 1, 12)
	if err != nil {
		return nil, fmt.Errorf("month field: %w", err)
	}
	dow, err := parseField(fields[4], 0, 7)
	if err != nil {
		return nil, fmt.Errorf("day-of-week field: %w", err)
	}
	if dow[7] {
		dow[0] = true
		delete(dow, 7)
	}

	return &Schedule{
		minute:  minute,
		hour:    hour,
		dom:     dom,
		month:   month,
		dow:     dow,
		domStar: fields[2] == "*",
		dowStar: fields[4] == "*",
	}, nil
}

// Match reports whether the schedule fires at the given time (to the minute).
// When both day-of-month and day-of-week are restricted, either matching is
// enough: the standard Vixie-cron rule.
func (s *Schedule) Match(t time.Time) bool {

	if !s.minute[t.Minute()] || !s.hour[t.Hour()] || !s.month[int(t.Month())] {
		return false
	}
	return s.dayMatches(t)
}

// nextHorizon bounds Next's search. Every expression Parse accepts that can
// fire at all fires within eight years: a February 29th is the longest wait,
// and leap days are usually four years apart but eight across a century year
// that is not a leap year (2096, then 2104 - 2100 has no February 29th). Nine
// years is a ceiling that only an impossible date - "0 0 30 2 *" - can reach,
// and it turns that case into a clean "never" rather than a loop.
const nextHorizon = 9 * 366

// Next returns the first minute strictly after `after` at which the schedule
// fires, read on `after`'s own clock, and false when it never fires.
//
// It walks days rather than minutes - a day that cannot match is skipped in one
// step - and builds each candidate with time.Date in `after`'s location, so it
// sees the same wall clock the controlplane's sweep does
// (internal/controlplane/schedule.go matches time.Now()). That includes the
// sweep's behaviour across a daylight-saving change: a minute the clock skips
// never exists to be matched, so time.Date normalising 02:30 into 03:30 is
// rejected here rather than reported as a firing that will not happen.
func (s *Schedule) Next(after time.Time) (time.Time, bool) {

	loc := after.Location()
	start := after.Truncate(time.Minute).Add(time.Minute)
	year, month, day := start.Date()

	for offset := 0; offset < nextHorizon; offset++ {
		date := time.Date(year, month, day+offset, 0, 0, 0, 0, loc)
		if !s.month[int(date.Month())] || !s.dayMatches(date) {
			continue
		}
		for hour := 0; hour < 24; hour++ {
			if !s.hour[hour] {
				continue
			}
			for minute := 0; minute < 60; minute++ {
				if !s.minute[minute] {
					continue
				}
				candidate := time.Date(date.Year(), date.Month(), date.Day(), hour, minute, 0, 0, loc)
				if candidate.Before(start) || candidate.Hour() != hour || candidate.Minute() != minute {
					continue
				}
				return candidate, true
			}
		}
	}
	return time.Time{}, false
}

// dayMatches is Match's day rule on its own: the Vixie-cron either-or when both
// day fields are restricted, both otherwise.
func (s *Schedule) dayMatches(t time.Time) bool {
	domMatch := s.dom[t.Day()]
	dowMatch := s.dow[int(t.Weekday())]
	if !s.domStar && !s.dowStar {
		return domMatch || dowMatch
	}
	return domMatch && dowMatch
}

// parseField expands one cron field into the set of values it allows.
func parseField(field string, min, max int) (map[int]bool, error) {

	set := map[int]bool{}

	for _, part := range strings.Split(field, ",") {
		rnge := part
		step := 1

		if slash := strings.Index(part, "/"); slash >= 0 {
			value, err := strconv.Atoi(part[slash+1:])
			if err != nil || value <= 0 {
				return nil, fmt.Errorf("invalid step in %q", part)
			}
			step = value
			rnge = part[:slash]
		}

		var lo, hi int
		switch {
		case rnge == "*":
			lo, hi = min, max
		case strings.Contains(rnge, "-"):
			dash := strings.Index(rnge, "-")
			var err error
			if lo, err = strconv.Atoi(rnge[:dash]); err != nil {
				return nil, fmt.Errorf("invalid range in %q", part)
			}
			if hi, err = strconv.Atoi(rnge[dash+1:]); err != nil {
				return nil, fmt.Errorf("invalid range in %q", part)
			}
		default:
			value, err := strconv.Atoi(rnge)
			if err != nil {
				return nil, fmt.Errorf("invalid value in %q", part)
			}
			lo, hi = value, value
		}

		if lo < min || hi > max || lo > hi {
			return nil, fmt.Errorf("value out of range [%d-%d] in %q", min, max, part)
		}
		for value := lo; value <= hi; value += step {
			set[value] = true
		}
	}

	return set, nil
}
