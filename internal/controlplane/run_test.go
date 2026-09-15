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

// A manifest cannot write a bool: hclStep.Args and hclManifestSchedule.Args are
// map[string]string, so every orchestration step and schedule that reaches
// resolveFunction carries `required` as a string. The `.(bool)` assertion this
// replaced failed on all of them and fell through to false - and on reboot,
// false is not "do nothing", it is "reboot unconditionally". konfig's own
// documented monthly-patch orchestration, `args = { required = "true" }`, took
// down every host its selector matched instead of only the hosts that said they
// needed a reboot.
//
// A value that is neither true nor false fails the step rather than defaulting,
// for the same reason: the zero value here is the destructive branch.
func TestResolveRebootRequired(t *testing.T) {

	cases := map[string]struct {
		args         map[string]interface{}
		wantRequired bool
		wantErr      bool
	}{
		"the documented manifest spelling":     {map[string]interface{}{"required": "true"}, true, false},
		"the string false":                     {map[string]interface{}{"required": "false"}, false, false},
		"a real bool from the api path":        {map[string]interface{}{"required": true}, true, false},
		"absent means unconditional":           {nil, false, false},
		"empty means unconditional":            {map[string]interface{}{"required": ""}, false, false},
		"the numeric truth ParseBool takes":    {map[string]interface{}{"required": "1"}, true, false},
		"a word is refused, not read as false": {map[string]interface{}{"required": "yes"}, false, true},
		"a typo is refused, not read as false": {map[string]interface{}{"required": "ture"}, false, true},
		"a number is refused":                  {map[string]interface{}{"required": 1}, false, true},
	}

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			taskType, payload, err := resolveFunction("reboot", testCase.args)
			if (err != nil) != testCase.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, testCase.wantErr)
			}
			if testCase.wantErr {
				return
			}
			if taskType != "reboot" {
				t.Errorf("taskType = %q, want reboot", taskType)
			}
			if payload["required"] != testCase.wantRequired {
				t.Errorf("required = %v, want %v", payload["required"], testCase.wantRequired)
			}
		})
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
