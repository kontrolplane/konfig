package main

import "testing"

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
