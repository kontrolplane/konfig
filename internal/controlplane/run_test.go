package controlplane

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

func TestResolveFunction(t *testing.T) {

	cases := []struct {
		name     string
		function string
		args     map[string]interface{}
		wantType string
		wantErr  bool
	}{
		{"ping", "ping", nil, "ping", false},
		{"command", "command", map[string]interface{}{"command": "uptime"}, "shell", false},
		{"command missing command", "command", nil, "", true},
		{"package", "package", map[string]interface{}{"name": "nginx"}, "package", false},
		{"package missing name", "package", nil, "", true},
		{"service", "service", map[string]interface{}{"name": "nginx"}, "service", false},
		{"service missing name", "service", nil, "", true},
		{"file read", "file", map[string]interface{}{"path": "/etc/motd"}, "file_read", false},
		{"file missing path", "file", nil, "", true},
		{"unknown", "bogus", nil, "", true},
	}

	for _, testCase := range cases {
		taskType, _, err := resolveFunction(testCase.function, testCase.args)
		if (err != nil) != testCase.wantErr {
			t.Errorf("%s: err = %v, wantErr %v", testCase.name, err, testCase.wantErr)
		}
		if err == nil && taskType != testCase.wantType {
			t.Errorf("%s: taskType = %q, want %q", testCase.name, taskType, testCase.wantType)
		}
	}
}

func TestParseBatch(t *testing.T) {

	cases := []struct {
		name    string
		spec    string
		total   int
		want    int
		wantErr bool
	}{
		{"empty means no batching", "", 10, 0, false},
		{"fixed count", "5", 20, 5, false},
		{"percentage", "25%", 20, 5, false},
		{"percentage rounds up to at least one", "1%", 10, 1, false},
		{"zero is invalid", "0", 10, 0, true},
		{"negative is invalid", "-3", 10, 0, true},
		{"garbage is invalid", "abc", 10, 0, true},
		{"bad percentage is invalid", "x%", 10, 0, true},
	}

	for _, testCase := range cases {
		got, err := parseBatch(testCase.spec, testCase.total)
		if (err != nil) != testCase.wantErr {
			t.Errorf("%s: err = %v, wantErr %v", testCase.name, err, testCase.wantErr)
		}
		if err == nil && got != testCase.want {
			t.Errorf("%s: parseBatch = %d, want %d", testCase.name, got, testCase.want)
		}
	}
}

// TestBuildJobReport covers a job mid-flight: three agents targeted, only two
// tasks dispatched so far, one of which is still running.
func TestBuildJobReport(t *testing.T) {

	store := storage.NewFake()
	cp := NewControlplane(store, nil)

	job := &types.Job{Id: "job1", Function: "ping", Targets: 3, CreatedAt: time.Now()}
	store.CreateJob(t.Context(), job)

	store.CreateTask(t.Context(), &types.Task{Id: "t1", AgentId: "a", JobId: "job1", Status: types.TaskStatusCompleted, Result: "pong"})
	store.CreateTask(t.Context(), &types.Task{Id: "t2", AgentId: "b", JobId: "job1", Status: types.TaskStatusRunning})
	store.CreateTask(t.Context(), &types.Task{Id: "t3", AgentId: "c", JobId: "other", Status: types.TaskStatusCompleted})

	report, err := cp.buildJobReport(t.Context(), job)
	if err != nil {
		t.Fatalf("buildJobReport: %v", err)
	}

	if report.Total != 3 {
		t.Errorf("Total = %d, want 3 (the target count, not tasks dispatched so far)", report.Total)
	}
	if report.Returned != 1 {
		t.Errorf("Returned = %d, want 1", report.Returned)
	}
	if report.Complete {
		t.Error("Complete = true, want false while a target has not returned")
	}
}
