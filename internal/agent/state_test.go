package agent

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// orderNodes is the piece we can test without touching the real filesystem or
// package/service managers: it must honour requisites and reject cycles.
func TestOrderNodesHonoursRequire(t *testing.T) {

	nodes := []*stateNode{
		{id: "service.nginx", require: []string{"file.conf"}},
		{id: "file.conf", require: []string{"package.nginx"}},
		{id: "package.nginx"},
	}

	ordered, err := orderNodes(nodes)
	if err != nil {
		t.Fatalf("orderNodes: %v", err)
	}

	position := map[string]int{}
	for index, node := range ordered {
		position[node.id] = index
	}

	if !(position["package.nginx"] < position["file.conf"] && position["file.conf"] < position["service.nginx"]) {
		order := []string{}
		for _, node := range ordered {
			order = append(order, node.id)
		}
		t.Errorf("wrong order: %v", order)
	}
}

func TestOrderNodesUnknownRequisite(t *testing.T) {

	nodes := []*stateNode{
		{id: "service.nginx", require: []string{"file.missing"}},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("expected an error for an unknown requisite")
	}
}

func TestOrderNodesCycle(t *testing.T) {

	nodes := []*stateNode{
		{id: "a.one", require: []string{"a.two"}},
		{id: "a.two", require: []string{"a.one"}},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("expected a cycle error")
	}
}

// runState with test=true must not touch the system: a file resource pointing
// at an unwritable path still reports (would change) rather than erroring,
// because test mode skips the write.
func TestRunStateTestModeDoesNotWrite(t *testing.T) {

	desired := types.DesiredState{
		Files: []types.File{
			{Name: "probe", Path: "/proc/cannot-write-here", Content: "x"},
		},
	}

	report, err := runState(desired, true)
	if err != nil {
		t.Fatalf("test-mode run should not fail: %v", err)
	}
	if !strings.Contains(report.Text, "would change") {
		t.Errorf("report = %q, want it to mention 'would change'", report.Text)
	}
}

// A "fast" re-dispatch of a state that already converged clean skips the check
// pass entirely, so out-of-band drift is NOT corrected there; a normal (never
// fast) converge, like the periodic drift check, still catches it.
func TestApplyStateFastPathSkipsUnchangedState(t *testing.T) {

	cleanStateHash.reset() // isolate from any prior test in this package

	dir := filepath.Join(t.TempDir(), "managed")
	desired := types.DesiredState{
		Files: []types.File{{Name: "d", Path: dir, Ensure: "directory"}},
	}

	// First converge (not fast) creates the directory and caches its hash.
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatalf("first converge: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("directory was not created: %v", err)
	}

	// Something removes the directory out of band.
	os.RemoveAll(dir)

	// A fast re-dispatch of the identical state skips the check pass.
	report, err := applyState(map[string]interface{}{"state": desired, "fast": true})
	if err != nil {
		t.Fatalf("fast converge: %v", err)
	}
	if !strings.Contains(report.Text, "no-op") {
		t.Errorf("fast converge report = %q, want a no-op", report.Text)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Error("fast path should have skipped, but the directory was recreated")
	}

	// A normal converge (fast=false, as the drift check runs) catches the drift.
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatalf("drift converge: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Errorf("non-fast converge should have recreated the directory: %v", err)
	}
}

// benchState is a desired state of n already-satisfied plain files: converging
// it is a no-op, so a full pass pays the check cost (stat + read per file) for
// nothing: exactly what the fast path exists to skip.
func benchState(dir string, n int) types.DesiredState {
	files := make([]types.File, n)
	for i := range files {
		name := fmt.Sprintf("f%d", i)
		files[i] = types.File{Name: name, Path: filepath.Join(dir, name), Content: "managed"}
	}
	return types.DesiredState{Files: files}
}

// BenchmarkNoOpConvergeFullPass measures the cost of a no-op converge that still
// runs the full check pass: the baseline the fast path improves on.
func BenchmarkNoOpConvergeFullPass(b *testing.B) {
	desired := benchState(b.TempDir(), 20)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(map[string]interface{}{"state": desired})
	}
}

// BenchmarkNoOpConvergeFastPath measures the same no-op converge on the fast
// path: a hash compare, no filesystem work.
func BenchmarkNoOpConvergeFastPath(b *testing.B) {
	cleanStateHash.reset()
	desired := benchState(b.TempDir(), 20)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(map[string]interface{}{"state": desired, "fast": true})
	}
}

// TestReportCountsSkippedSeparately pins the summary against its own lines. A
// skipped resource used to be filed into the failed map, so a run with one real
// failure and one skip led with "2 failed" above a report that said one of each,
// and the console showed the header.
func TestReportCountsSkippedSeparately(t *testing.T) {

	directory := t.TempDir()

	state := types.DesiredState{
		Files: []types.File{
			// Converges: the run has something that changed.
			{Name: "ok", Path: filepath.Join(directory, "ok.conf"), Content: "x\n", Mode: "0644"},
			// Fails: an invalid mode is rejected before anything is written.
			{Name: "bad", Path: filepath.Join(directory, "bad.conf"), Content: "x\n", Mode: "not-a-mode"},
			// Skipped: it requires the one that failed.
			{
				Name:       "blocked",
				Path:       filepath.Join(directory, "blocked.conf"),
				Content:    "x\n",
				Mode:       "0644",
				Requisites: types.Requisites{Require: []string{"file.bad"}},
			},
			// Skipped too, by the skip above rather than by the failure.
			{
				Name:       "downstream",
				Path:       filepath.Join(directory, "downstream.conf"),
				Content:    "x\n",
				Mode:       "0644",
				Requisites: types.Requisites{Require: []string{"file.blocked"}},
			},
		},
	}

	// A run with a failure still reports. The report used to be returned *inside*
	// the error with the result left empty, so a converge where one resource of
	// four failed gave the console a failure and no detail; the two are separate
	// returns now, and the error is a summary rather than the whole report.
	report, err := runState(state, false)
	if err == nil {
		t.Fatal("a run containing a failed resource should report an error")
	}
	if report.Text == "" {
		t.Fatal("a partial failure returned no report")
	}
	if len(report.Results) != 4 {
		t.Errorf("results = %d, want one per resource in the run", len(report.Results))
	}
	// The failure is a short summary; the detail lives in the report.
	if strings.Contains(err.Error(), "summary:") {
		t.Errorf("the whole report is still inside the error: %v", err)
	}

	if !strings.Contains(report.Text, "summary: 1 changed, 1 failed, 2 skipped, 0 unchanged") {
		t.Errorf("summary does not match the lines below it:\n%s", report.Text)
	}
	// The cause each skip names has to be the real one.
	if !strings.Contains(report.Text, "file.blocked: skipped (requisite file.bad failed)") {
		t.Errorf("a skip behind a failure should name the failure:\n%s", report.Text)
	}
	if !strings.Contains(report.Text, "file.downstream: skipped (requisite file.blocked was skipped)") {
		t.Errorf("a skip behind a skip should say so, not call it a failure:\n%s", report.Text)
	}
	// And the counts have to add up to the resources in the run, which is what
	// makes the header checkable against the body.
	if !strings.Contains(report.Text, "file.ok: ") {
		t.Errorf("the converged resource is missing from the report:\n%s", report.Text)
	}
}

// TestGroupsAreBuiltBeforeUsers pins the tiebreak order. Nothing requires the
// group here, so only the build order stops useradd from creating a group of its
// own and leaving the declared gid unused.
func TestGroupsAreBuiltBeforeUsers(t *testing.T) {

	nodes := buildNodes(types.DesiredState{
		Users:  []types.UserAccount{{Name: "deploy", Ensure: "present"}},
		Groups: []types.Group{{Name: "deploy", Ensure: "present", GID: "2000"}},
	})

	group, user := -1, -1
	for i, node := range nodes {
		switch node.id {
		case "group.deploy":
			group = i
		case "user.deploy":
			user = i
		}
	}
	if group == -1 || user == -1 {
		t.Fatalf("both nodes should be built: group=%d user=%d", group, user)
	}
	if group > user {
		t.Errorf("group.deploy is built at %d, after user.deploy at %d", group, user)
	}
}

// The structured half of a converge report. A converge's whole output used to be
// a newline-joined string, so every consumer re-derived structure from prose: the
// console sniffed for a "summary:" prefix, the CLI grepped the first line, and a
// per-resource duration or a renderable diff had nowhere to live.
func TestStateReportIsStructured(t *testing.T) {

	dir := t.TempDir()
	existing := filepath.Join(dir, "traefik.yml")
	if err := os.WriteFile(existing, []byte("log:\n  level: INFO\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	state := types.DesiredState{Files: []types.File{
		{Name: "config", Path: existing, Content: "log:\n  level: DEBUG\n", Mode: "0600"},
		{Name: "steady", Path: filepath.Join(dir, "steady"), Content: "same\n"},
	}}

	// Converge twice: the second run is where "unchanged" has to be reported as
	// its own verdict rather than as the absence of one.
	if _, err := runState(state, false); err != nil {
		t.Fatal(err)
	}
	report, err := runState(state, false)
	if err != nil {
		t.Fatal(err)
	}

	if len(report.Results) != 2 {
		t.Fatalf("results = %d, want one per resource", len(report.Results))
	}
	for _, result := range report.Results {
		if result.Verdict != types.VerdictUnchanged {
			t.Errorf("%s: verdict = %q, want unchanged on a second converge", result.Id, result.Verdict)
		}
	}
	// The counts are the run's shape, and they add up to it: that invariant is
	// what lets a summary be checked against the lines under it.
	if report.Unchanged != 2 || report.Total() != 2 {
		t.Errorf("counts do not describe the run: %+v", report)
	}
	// And the flat text is derived from the structure rather than the reverse.
	if !strings.HasPrefix(report.Text, "summary: 0 changed, 0 failed, 0 skipped, 2 unchanged") {
		t.Errorf("derived text does not match the structure:\n%s", report.Text)
	}
}

// A file reports what moved, field by field, not only that something did: a bare
// "changed" left an operator unable to tell a rewritten config from a mode
// correction.
func TestFileReportsWhatChanged(t *testing.T) {

	dir := t.TempDir()
	path := filepath.Join(dir, "traefik.yml")
	if err := os.WriteFile(path, []byte("log:\n  level: INFO\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	report, err := runState(types.DesiredState{Files: []types.File{
		{Name: "config", Path: path, Content: "log:\n  level: DEBUG\n", Mode: "0600"},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}

	result := report.Results[0]
	if result.Verdict != types.VerdictChanged {
		t.Fatalf("verdict = %q, want changed", result.Verdict)
	}

	moved := map[string]types.Change{}
	for _, change := range result.Changes {
		moved[change.Field] = change
	}
	if _, ok := moved["content"]; !ok {
		t.Errorf("content was rewritten and not reported: %+v", result.Changes)
	}
	if mode := moved["mode"]; mode.From != "0644" || mode.To != "0600" {
		t.Errorf("mode change = %+v, want 0644 -> 0600", mode)
	}
	// The diff rides its own field on a real converge, not only on a dry run, and
	// is kept out of the change list: a body can be a rendered secret and a change
	// list is read in more places than a diff is.
	if !strings.Contains(result.Diff, "+  level: DEBUG") {
		t.Errorf("the converge carries no diff: %q", result.Diff)
	}
	for _, change := range result.Changes {
		if strings.Contains(change.To, "DEBUG") {
			t.Errorf("file content leaked into the change list: %+v", change)
		}
	}
	// Every resource is timed, which is what finds the one slow resource in a
	// converge that is slow overall.
	if result.DurationMs < 0 {
		t.Errorf("duration = %d", result.DurationMs)
	}
}

// on_fail is the mirror of on_changes against the failed set: a resource that
// runs *because* something failed. Without it a resource behind a failure can
// only be skipped, so a converge could never roll back or raise an alarm itself.
func TestOnFailRunsOnlyWhenARequisiteFailed(t *testing.T) {

	dir := t.TempDir()
	rollback := filepath.Join(dir, "rollback")
	quiet := filepath.Join(dir, "quiet")

	state := types.DesiredState{
		Files: []types.File{
			// Fails: /proc is read-only.
			{Name: "bad", Path: "/proc/definitely/not/writable", Content: "x"},
			{Name: "ok", Path: filepath.Join(dir, "ok"), Content: "fine\n"},
			// Runs because file.bad failed.
			{Name: "rollback", Path: rollback, Content: "rolled back\n",
				Requisites: types.Requisites{OnFail: []string{"file.bad"}}},
			// Does not run: file.ok succeeded.
			{Name: "quiet", Path: quiet, Content: "should not exist\n",
				Requisites: types.Requisites{OnFail: []string{"file.ok"}}},
		},
	}

	report, err := runState(state, false)
	if err == nil {
		t.Fatal("a run containing a failed resource should report an error")
	}

	if _, err := os.Stat(rollback); err != nil {
		t.Errorf("the on_fail handler did not run: %v", err)
	}
	if _, err := os.Stat(quiet); err == nil {
		t.Error("an on_fail handler ran when its requisite succeeded")
	}

	verdicts := map[string]types.Verdict{}
	reasons := map[string]string{}
	for _, result := range report.Results {
		verdicts[result.Id] = result.Verdict
		reasons[result.Id] = result.Reason
	}

	if verdicts["file.rollback"] != types.VerdictChanged {
		t.Errorf("the handler's verdict = %q, want changed", verdicts["file.rollback"])
	}
	// Not skipped: a resource waiting on a failure is triggered by it, not
	// blocked by it, which is the distinction the runner has to make before the
	// skip check would drop it.
	if verdicts["file.quiet"] != types.VerdictUnchanged {
		t.Errorf("an untriggered handler = %q, want unchanged", verdicts["file.quiet"])
	}
	if reasons["file.quiet"] != "no on_fail trigger" {
		t.Errorf("an untriggered handler should say why: %q", reasons["file.quiet"])
	}
	// And the failure it answered is still counted as one: a handler running does
	// not make the run a success.
	if report.Failed != 1 {
		t.Errorf("failed = %d, want the one real failure", report.Failed)
	}
}

// validate is salt's check_cmd: the files with the highest blast radius are the
// ones a typo locks you out of, so the candidate is checked before it is moved
// into place and a failure leaves the working file untouched.
func TestValidateRefusesToInstallABadFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "sshd_config")
	if err := os.WriteFile(path, []byte("PermitRootLogin no\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	report, err := runState(types.DesiredState{Files: []types.File{
		{Name: "sshd", Path: path, Content: "this would lock you out\n", Validate: "false"},
	}}, false)
	if err == nil {
		t.Fatal("a file that fails validation should fail its resource")
	}

	// The working file survives, which is the entire point.
	current, readErr := os.ReadFile(path)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(current) != "PermitRootLogin no\n" {
		t.Errorf("the destination was overwritten despite validation failing: %q", current)
	}
	if report.Results[0].Verdict != types.VerdictFailed {
		t.Errorf("verdict = %q, want failed", report.Results[0].Verdict)
	}
	if !strings.Contains(report.Results[0].Reason, "validate failed") {
		t.Errorf("the failure should name validation: %q", report.Results[0].Reason)
	}
}

// A validate command that passes installs the file, and %s is the candidate
// rather than the destination: what is checked is exactly what is installed.
func TestValidateInstallsWhenItPasses(t *testing.T) {

	path := filepath.Join(t.TempDir(), "config")

	if _, err := runState(types.DesiredState{Files: []types.File{
		// grep the candidate: passes only if the temp file really holds the content.
		{Name: "config", Path: path, Content: "expected\n", Validate: "grep -q expected %s"},
	}}, false); err != nil {
		t.Fatalf("a file that passes validation should be installed: %v", err)
	}

	current, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(current) != "expected\n" {
		t.Errorf("content = %q, want the validated content", current)
	}
}

// Guards on every kind, not only on `command`. salt puts them everywhere for
// mundane reasons ("only on the host holding the VIP"), and having them on one
// kind meant wrapping a perfectly good `file` in a shell command and losing
// everything the resource knew how to do.
func TestGuardsApplyToEveryKind(t *testing.T) {

	dir := t.TempDir()
	marker := filepath.Join(dir, "marker")
	if err := os.WriteFile(marker, []byte("here\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	guarded := filepath.Join(dir, "guarded")
	wanted := filepath.Join(dir, "wanted")

	report, err := runState(types.DesiredState{Files: []types.File{
		// creates: the marker exists, so this file is left alone.
		{Name: "skipped_by_creates", Path: guarded, Content: "x\n",
			Requisites: types.Requisites{Creates: marker}},
		// unless: the command succeeds, so this one too.
		{Name: "skipped_by_unless", Path: filepath.Join(dir, "unless"), Content: "x\n",
			Requisites: types.Requisites{Unless: "true"}},
		// only_if: the command fails, so this one is not applied.
		{Name: "skipped_by_only_if", Path: filepath.Join(dir, "only_if"), Content: "x\n",
			Requisites: types.Requisites{OnlyIf: "false"}},
		// only_if that holds: applied.
		{Name: "wanted", Path: wanted, Content: "x\n",
			Requisites: types.Requisites{OnlyIf: "true"}},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}

	for _, path := range []string{guarded, filepath.Join(dir, "unless"), filepath.Join(dir, "only_if")} {
		if _, err := os.Stat(path); err == nil {
			t.Errorf("%s was written despite its guard", filepath.Base(path))
		}
	}
	if _, err := os.Stat(wanted); err != nil {
		t.Errorf("a resource whose only_if held was not applied: %v", err)
	}

	// A satisfied guard is unchanged, never skipped: skipped is reserved for a
	// resource blocked by a failed requisite, and conflating the two would make
	// the four-way count lie about why a resource did nothing.
	if report.Skipped != 0 {
		t.Errorf("skipped = %d, want 0: a guard is not a skip", report.Skipped)
	}
	if report.Unchanged != 3 || report.Changed != 1 {
		t.Errorf("counts = %d unchanged, %d changed; want 3 and 1", report.Unchanged, report.Changed)
	}

	reasons := map[string]string{}
	for _, result := range report.Results {
		reasons[result.Id] = result.Reason
	}
	if reasons["file.skipped_by_creates"] != "creates exists" {
		t.Errorf("a creates guard should say so: %q", reasons["file.skipped_by_creates"])
	}
	if reasons["file.skipped_by_unless"] != "unless" {
		t.Errorf("an unless guard should say so: %q", reasons["file.skipped_by_unless"])
	}
}

// The clean-state hash used to be in memory only, so every agent restart cost the
// fleet a full check pass - and the agent-upgrade story is a converge that
// restarts the agent, so an upgraded fleet paid it on every host at once.

// converged builds a desired state that is already satisfied, so converging it is
// clean and the marker is written.
func convergedState(t *testing.T) (types.DesiredState, map[string]interface{}) {

	t.Helper()

	path := filepath.Join(t.TempDir(), "managed")
	if err := os.WriteFile(path, []byte("managed"), 0o644); err != nil {
		t.Fatal(err)
	}
	desired := types.DesiredState{Files: []types.File{{Name: "managed", Path: path, Content: "managed"}}}
	return desired, map[string]interface{}{"state": desired, "fast": true}
}

func TestTheCleanStateMarkerSurvivesARestart(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	// This process converges clean, which writes the marker.
	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatal(err)
	}

	// A restart: a cold cache reading the same directory.
	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)

	report, err := applyState(fastPayload)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(report.Text, "no-op") {
		t.Errorf("a restarted agent full-passed: report = %q", report.Text)
	}
}

// A hash written by another build must not be trusted: "this host matches this
// state" is a claim about what *that* code checked, and a release that changes
// what a resource converges would otherwise skip the converge that applies the
// new meaning and report the host as converged.
func TestAMarkerFromAnotherBuildIsDiscarded(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatal(err)
	}

	// Rewrite the marker as an older agent would have left it, keeping the hash.
	blob, err := os.ReadFile(filepath.Join(dir, convergedStateFile))
	if err != nil {
		t.Fatal(err)
	}
	var stored storedConvergedState
	if err := json.Unmarshal(blob, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Hash == "" {
		t.Fatal("the marker holds no hash")
	}
	if stored.Build != agentBuild() {
		t.Fatalf("the marker records build %q, want this binary's %q", stored.Build, agentBuild())
	}
	stored.Build = "v0.0.1/older/2020-01-01T00:00:00Z"
	rewritten, err := json.Marshal(stored)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, convergedStateFile), rewritten, 0o600); err != nil {
		t.Fatal(err)
	}

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)

	report, err := applyState(fastPayload)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(report.Text, "no-op") {
		t.Error("a marker from another build was trusted: an upgraded agent skipped the converge that applies its new semantics")
	}
}

// A corrupt or absent marker must cost a full pass, never a failure: an agent
// that cannot read it has to keep converging.
func TestACorruptMarkerOnlyCostsAFullPass(t *testing.T) {

	dir := t.TempDir()
	_, fastPayload := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	if err := os.WriteFile(filepath.Join(dir, convergedStateFile), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)

	report, err := applyState(fastPayload)
	if err != nil {
		t.Fatalf("a corrupt marker failed the converge: %v", err)
	}
	if strings.Contains(report.Text, "no-op") {
		t.Error("a corrupt marker was read as a clean state")
	}
}

// The marker records this host's converged state, and the state directory is 0700
// for the identity key beside it, but the file's own mode is what a reader sees.
func TestTheMarkerIsWrittenPrivately(t *testing.T) {

	dir := t.TempDir()
	desired, _ := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatal(err)
	}

	info, err := os.Stat(filepath.Join(dir, convergedStateFile))
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("%s mode = %04o, want 0600", convergedStateFile, mode)
	}
}

// A test with no state directory configured must not write one: converging in a
// test would otherwise drop a file in the developer's home, the same reason
// activeBeacons and activeFileSource are nil here.
func TestWithNoStateDirectoryNothingIsPersisted(t *testing.T) {

	desired, _ := convergedState(t)

	cleanStateHash.dir = ""
	cleanStateHash.reset()
	t.Cleanup(func() { cleanStateHash.reset() })

	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatal(err)
	}
	// Nothing to assert about a file that was never named; what matters is that
	// the in-memory half still works, so the fast path is not lost in tests.
	if !cleanStateHash.matches(cleanStateHash.hash) {
		t.Error("the in-memory clean state was not recorded")
	}
}

// The hazard the persisted marker introduces: the first dispatch a restarted
// agent receives can now *be* a fast no-op, and beacons used to be configured
// after that return - so the agent came back with no watchers at all and stayed
// that way until the desired state next changed.
func TestAFastNoOpStillConfiguresBeacons(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)
	desired.Beacons = []types.Beacon{{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 90}}
	fastPayload["state"] = desired

	t.Cleanup(func() {
		cleanStateHash.dir = ""
		cleanStateHash.reset()
		activeBeacons = nil
	})

	activeBeacons = newBeaconManager(nil, "agent-1", "token")

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(map[string]interface{}{"state": desired}); err != nil {
		t.Fatal(err)
	}

	// A restart: cold cache, cold beacon manager, and the first dispatch is a
	// fast no-op.
	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	activeBeacons = newBeaconManager(nil, "agent-1", "token")

	report, err := applyState(fastPayload)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(report.Text, "no-op") {
		t.Fatalf("the dispatch was not the fast path this test is about: %q", report.Text)
	}

	activeBeacons.mu.Lock()
	watching := len(activeBeacons.beacons)
	activeBeacons.mu.Unlock()
	if watching != 1 {
		t.Errorf("a restarted agent taking the fast path is watching %d beacons, want 1", watching)
	}
}

// A dry run must not reconfigure the live watchers: reporting what would change
// is not changing what the host watches.
func TestADryRunDoesNotReconfigureBeacons(t *testing.T) {

	desired, _ := convergedState(t)
	desired.Beacons = []types.Beacon{{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 90}}

	t.Cleanup(func() { activeBeacons = nil })
	activeBeacons = newBeaconManager(nil, "agent-1", "token")

	if _, err := applyState(map[string]interface{}{"state": desired, "test": true}); err != nil {
		t.Fatal(err)
	}

	activeBeacons.mu.Lock()
	watching := len(activeBeacons.beacons)
	activeBeacons.mu.Unlock()
	if watching != 0 {
		t.Errorf("a dry run configured %d beacons", watching)
	}
}
