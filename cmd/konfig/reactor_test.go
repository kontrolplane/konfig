package main

import "testing"

func TestParseReactorPattern(t *testing.T) {

	cases := []struct {
		in       string
		category string
		event    string
	}{
		{"beacon.service_down", "beacon", "service_down"},
		{"beacon", "beacon", ""},
		{"beacon.*", "beacon", ""},
		{"*.registered", "", "registered"},
		{"", "", ""},
		{"*", "", ""},
	}

	for _, testCase := range cases {
		category, event := parseReactorPattern(testCase.in)
		if category != testCase.category || event != testCase.event {
			t.Errorf("parseReactorPattern(%q) = (%q, %q), want (%q, %q)", testCase.in, category, event, testCase.category, testCase.event)
		}
	}
}
