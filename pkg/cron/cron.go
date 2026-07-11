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
// enough — the standard Vixie-cron rule.
func (s *Schedule) Match(t time.Time) bool {

	if !s.minute[t.Minute()] || !s.hour[t.Hour()] || !s.month[int(t.Month())] {
		return false
	}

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
