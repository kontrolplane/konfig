package messagebus

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestEventSubject(t *testing.T) {

	cases := []struct {
		name  string
		event *types.Event
		want  string
	}{
		{"org scoped", &types.Event{OrgId: "org-1", Category: "agent", Name: "online"}, "events.org-1.agent.online"},
		{"empty org becomes none", &types.Event{OrgId: "", Category: "job", Name: "returned"}, "events.none.job.returned"},
		{"beacon", &types.Event{OrgId: "org-2", Category: "beacon", Name: "service_down"}, "events.org-2.beacon.service_down"},
	}

	for _, testCase := range cases {
		if got := eventSubject(testCase.event); got != testCase.want {
			t.Errorf("%s: eventSubject = %q, want %q", testCase.name, got, testCase.want)
		}
	}
}
