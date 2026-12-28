package handlers

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The next run is read off the clock it is handed, as the sweep reads its own,
// and sent as an instant in UTC. A cron that cannot parse or cannot ever fire
// sends nothing rather than a zero time, which a browser would render as 1970.
func TestWithNextRun(t *testing.T) {

	plus2 := time.FixedZone("plus2", 2*60*60)
	now := time.Date(2026, 12, 28, 19, 10, 0, 0, plus2)

	daily := types.Schedule{Cron: "0 3 * * *"}
	withNextRun(&daily, now)
	if daily.NextRunAt == nil {
		t.Fatal("daily schedule got no next run")
	}
	// 03:00 on the controlplane's clock (+02:00) is 01:00 UTC.
	if want := time.Date(2026, 12, 29, 1, 0, 0, 0, time.UTC); !daily.NextRunAt.Equal(want) || daily.NextRunAt.Location() != time.UTC {
		t.Errorf("next run = %s, want %s in UTC", daily.NextRunAt, want)
	}

	for _, spec := range []string{"often", "0 0 30 2 *"} {
		schedule := types.Schedule{Cron: spec}
		withNextRun(&schedule, now)
		if schedule.NextRunAt != nil {
			t.Errorf("cron %q got next run %s, want none", spec, schedule.NextRunAt)
		}
	}

	// Early in a minute the schedule matches, before the sweep's tick has fired
	// it, the next run is this minute - not the same time tomorrow.
	early := time.Date(2026, 12, 29, 3, 0, 5, 0, plus2)
	due := types.Schedule{Cron: "0 3 * * *"}
	withNextRun(&due, early)
	if want := time.Date(2026, 12, 29, 1, 0, 0, 0, time.UTC); due.NextRunAt == nil || !due.NextRunAt.Equal(want) {
		t.Errorf("next run early in a due minute = %v, want %s", due.NextRunAt, want)
	}

	// Once the sweep has recorded a run inside this minute, it is tomorrow's.
	fired := time.Date(2026, 12, 29, 3, 0, 20, 0, plus2).UTC()
	ran := types.Schedule{Cron: "0 3 * * *", LastRunAt: &fired}
	withNextRun(&ran, time.Date(2026, 12, 29, 3, 0, 40, 0, plus2))
	if want := time.Date(2026, 12, 30, 1, 0, 0, 0, time.UTC); ran.NextRunAt == nil || !ran.NextRunAt.Equal(want) {
		t.Errorf("next run after firing this minute = %v, want %s", ran.NextRunAt, want)
	}
}
