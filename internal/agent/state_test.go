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

	// The members, not just the fact. A cycle in a state merged from several
	// profiles is unfindable from "requisite cycle among resources", which is all
	// this used to say.
	for _, id := range []string{"a.one", "a.two"} {
		if !strings.Contains(err.Error(), id) {
			t.Errorf("error %q does not name %s: an operator cannot find a cycle that is not named", err, id)
		}
	}
}

// Two resources sharing an id must fail the whole converge rather than one of
// them being silently dropped.
//
// The map keyed by id collapsed them, and the ordering loop then skipped the
// second: it never applied, never appeared in the report, and the run returned
// success - which also cached the state hash, so every later fast dispatch
// no-opped on a host that was missing a resource. Reachable from ordinary
// config, because Kind.Merge dedupes files by path while File.Id is built from
// name.
func TestADuplicateResourceIdIsRejected(t *testing.T) {

	nodes := []*stateNode{
		{id: "file.shared"},
		{id: "file.shared"},
		{id: "package.nginx"},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("two resources sharing an id were accepted; one of them would be dropped in silence")
	}
	if !strings.Contains(err.Error(), "file.shared") {
		t.Errorf("error %q does not name the duplicated id", err)
	}
}

// on_fail is an ordering edge, so a handler runs after the thing it answers for
// whatever order the kinds were emitted in.
//
// buildNodes emits files before commands, so a `file` handler answering for a
// `command` was evaluated against a failed set that did not yet contain it, and
// the rollback the feature exists for simply did not run. The edge is reverse -
// the handler runs *because* its target failed - but it is still an edge.
func TestOnFailIsAnOrderingEdge(t *testing.T) {

	nodes := []*stateNode{
		{id: "file.rollback", onFail: []string{"command.migrate"}},
		{id: "command.migrate"},
	}

	ordered, err := orderNodes(nodes)
	if err != nil {
		t.Fatalf("orderNodes: %v", err)
	}

	position := map[string]int{}
	for index, node := range ordered {
		position[node.id] = index
	}
	if position["command.migrate"] > position["file.rollback"] {
		t.Error("the on_fail handler was ordered before the resource it answers for, so its trigger can never have fired")
	}
}

// And an on_fail naming something that does not exist is a config error, not a
// handler that reports "no on_fail trigger" for the life of the fleet.
func TestAnUnknownOnFailReferenceIsRejected(t *testing.T) {

	nodes := []*stateNode{
		{id: "command.rollback", onFail: []string{"command.typo"}},
	}

	_, err := orderNodes(nodes)
	if err == nil {
		t.Fatal("an on_fail naming a resource that does not exist was accepted")
	}
	if !strings.Contains(err.Error(), "command.typo") {
		t.Errorf("error %q does not name the missing resource", err)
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
// The sequence is: a first, non-fast converge creates the directory and caches
// its hash; something removes it out of band; a fast re-dispatch of the
// identical state skips the check pass and does not notice; and a normal
// converge does.
func TestApplyStateFastPathSkipsUnchangedState(t *testing.T) {

	cleanStateHash.reset()

	dir := filepath.Join(t.TempDir(), "managed")
	desired := types.DesiredState{
		Files: []types.File{{Name: "d", Path: dir, Ensure: "directory"}},
	}

	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		t.Fatalf("first converge: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("directory was not created: %v", err)
	}

	os.RemoveAll(dir)

	report, err := applyState(statePayload(map[string]interface{}{"state": desired, "fast": true}))
	if err != nil {
		t.Fatalf("fast converge: %v", err)
	}
	if !strings.Contains(report.Text, "no-op") {
		t.Errorf("fast converge report = %q, want a no-op", report.Text)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Error("fast path should have skipped, but the directory was recreated")
	}

	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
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

// The payloads are encoded once, outside the timer, because that is what the
// agent is actually handed: the controlplane encodes, NATS carries bytes, and
// applyState is given those bytes. Encoding inside the loop would measure the
// controlplane's work as if it were the agent's.
//
// BenchmarkNoOpConvergeFullPass measures the cost of a no-op converge that still
// runs the full check pass: the baseline the fast path improves on.
func BenchmarkNoOpConvergeFullPass(b *testing.B) {
	desired := benchState(b.TempDir(), 20)
	payload := statePayload(map[string]interface{}{"state": desired})
	if _, err := applyState(payload); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(payload)
	}
}

// BenchmarkNoOpConvergeFastPath measures the same no-op converge on the fast
// path: a hash compare, no filesystem work.
func BenchmarkNoOpConvergeFastPath(b *testing.B) {
	cleanStateHash.reset()
	desired := benchState(b.TempDir(), 20)
	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		b.Fatal(err)
	}
	fast := statePayload(map[string]interface{}{"state": desired, "fast": true})
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		applyState(fast)
	}
}

// TestReportCountsSkippedSeparately pins the summary against its own lines. A
// skipped resource used to be filed into the failed map, so a run with one real
// failure and one skip led with "2 failed" above a report that said one of each,
// and the console showed the header.
// The four resources cover each outcome: one changes, one fails because an
// invalid mode is rejected before anything is written, one is skipped because
// it requires the failure, and one is skipped by that skip rather than by the
// failure itself.
//
// A run with a failure still reports. The report used to be returned inside the
// error with the result left empty, so a converge where one resource of four
// failed gave the console a failure and no detail; the two are separate returns
// now, and the error is a short summary while the detail lives in the report.
// The cause each skip names has to be the real one, and the counts have to add
// up to the resources in the run, which is what makes the header checkable
// against the body.
func TestReportCountsSkippedSeparately(t *testing.T) {

	directory := t.TempDir()

	state := types.DesiredState{
		Files: []types.File{
			{Name: "ok", Path: filepath.Join(directory, "ok.conf"), Content: "x\n", Mode: "0644"},
			{Name: "bad", Path: filepath.Join(directory, "bad.conf"), Content: "x\n", Mode: "not-a-mode"},
			{
				Name:       "blocked",
				Path:       filepath.Join(directory, "blocked.conf"),
				Content:    "x\n",
				Mode:       "0644",
				Requisites: types.Requisites{Require: []string{"file.bad"}},
			},
			{
				Name:       "downstream",
				Path:       filepath.Join(directory, "downstream.conf"),
				Content:    "x\n",
				Mode:       "0644",
				Requisites: types.Requisites{Require: []string{"file.blocked"}},
			},
		},
	}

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
	if strings.Contains(err.Error(), "summary:") {
		t.Errorf("the whole report is still inside the error: %v", err)
	}

	if !strings.Contains(report.Text, "summary: 1 changed, 1 failed, 2 skipped, 0 unchanged") {
		t.Errorf("summary does not match the lines below it:\n%s", report.Text)
	}
	if !strings.Contains(report.Text, "file.blocked: skipped (requisite file.bad failed)") {
		t.Errorf("a skip behind a failure should name the failure:\n%s", report.Text)
	}
	if !strings.Contains(report.Text, "file.downstream: skipped (requisite file.blocked was skipped)") {
		t.Errorf("a skip behind a skip should say so, not call it a failure:\n%s", report.Text)
	}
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
// It converges twice, the second run being where "unchanged" has to be reported
// as its own verdict rather than as the absence of one. The counts are the
// run's shape and add up to it, which is the invariant that lets a summary be
// checked against the lines under it, and the flat text is derived from the
// structure rather than the reverse.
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
	if report.Unchanged != 2 || report.Total() != 2 {
		t.Errorf("counts do not describe the run: %+v", report)
	}
	if !strings.HasPrefix(report.Text, "summary: 0 changed, 0 failed, 0 skipped, 2 unchanged") {
		t.Errorf("derived text does not match the structure:\n%s", report.Text)
	}
}

// A file reports what moved, field by field, not only that something did: a bare
// "changed" left an operator unable to tell a rewritten config from a mode
// correction.
//
// The diff rides its own field on a real converge, not only on a dry run,
// and is kept out of the change list: a body can be a rendered secret and a
// change list is read in more places than a diff is. Every resource is
// timed, which is what finds the one slow resource in a converge that is
// slow overall.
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
	if !strings.Contains(result.Diff, "+  level: DEBUG") {
		t.Errorf("the converge carries no diff: %q", result.Diff)
	}
	for _, change := range result.Changes {
		if strings.Contains(change.To, "DEBUG") {
			t.Errorf("file content leaked into the change list: %+v", change)
		}
	}
	if result.DurationMs < 0 {
		t.Errorf("duration = %d", result.DurationMs)
	}
}

// on_fail is the mirror of on_changes against the failed set: a resource that
// runs *because* something failed. Without it a resource behind a failure can
// only be skipped, so a converge could never roll back or raise an alarm itself.
// One resource fails because /proc is read-only, a second runs because it did,
// and a third does not run because its own requisite succeeded. The one that
// ran is not skipped: a resource waiting on a failure is triggered by it rather
// than blocked by it, which is the distinction the runner has to make before
// the skip check would drop it. The failure it answered is still counted as
// one, because a handler running does not make the run a success.
func TestOnFailRunsOnlyWhenARequisiteFailed(t *testing.T) {

	dir := t.TempDir()
	rollback := filepath.Join(dir, "rollback")
	quiet := filepath.Join(dir, "quiet")

	state := types.DesiredState{
		Files: []types.File{
			{Name: "bad", Path: "/proc/definitely/not/writable", Content: "x"},
			{Name: "ok", Path: filepath.Join(dir, "ok"), Content: "fine\n"},
			{Name: "rollback", Path: rollback, Content: "rolled back\n",
				Requisites: types.Requisites{OnFail: []string{"file.bad"}}},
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
	if verdicts["file.quiet"] != types.VerdictUnchanged {
		t.Errorf("an untriggered handler = %q, want unchanged", verdicts["file.quiet"])
	}
	if reasons["file.quiet"] != "no on_fail trigger" {
		t.Errorf("an untriggered handler should say why: %q", reasons["file.quiet"])
	}
	if report.Failed != 1 {
		t.Errorf("failed = %d, want the one real failure", report.Failed)
	}
}

// validate is salt's check_cmd: the files with the highest blast radius are the
// ones a typo locks you out of, so the candidate is checked before it is moved
// into place and a failure leaves the working file untouched.
//
// The working file survives, which is the entire point.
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
//
// grep the candidate: passes only if the temp file really holds the
// content.
func TestValidateInstallsWhenItPasses(t *testing.T) {

	path := filepath.Join(t.TempDir(), "config")

	if _, err := runState(types.DesiredState{Files: []types.File{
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
// The cases cover creates with the marker present, unless with a succeeding
// command, only_if with a failing one, and only_if that holds. A satisfied
// guard is unchanged and never skipped: skipped is reserved for a resource
// blocked by a failed requisite, and conflating the two would make the
// four-way count lie about why a resource did nothing.
func TestGuardsApplyToEveryKind(t *testing.T) {

	dir := t.TempDir()
	marker := filepath.Join(dir, "marker")
	if err := os.WriteFile(marker, []byte("here\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	guarded := filepath.Join(dir, "guarded")
	wanted := filepath.Join(dir, "wanted")

	report, err := runState(types.DesiredState{Files: []types.File{
		{Name: "skipped_by_creates", Path: guarded, Content: "x\n",
			Requisites: types.Requisites{Creates: marker}},
		{Name: "skipped_by_unless", Path: filepath.Join(dir, "unless"), Content: "x\n",
			Requisites: types.Requisites{Unless: "true"}},
		{Name: "skipped_by_only_if", Path: filepath.Join(dir, "only_if"), Content: "x\n",
			Requisites: types.Requisites{OnlyIf: "false"}},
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
	// The guard itself, not just its kind: this line is emitted for every
	// guarded resource on every converge, and "unchanged (unless)" named
	// neither the command that ran nor what it answered.
	if got := reasons["file.skipped_by_creates"]; !strings.HasPrefix(got, "creates ") || !strings.HasSuffix(got, " already exists") {
		t.Errorf("a creates guard should name the path it found: %q", got)
	}
	if got := reasons["file.skipped_by_unless"]; !strings.Contains(got, `unless "true"`) {
		t.Errorf("an unless guard should name the command it ran: %q", got)
	}
}

// The clean-state hash used to be in memory only, so every agent restart cost the
// fleet a full check pass - and the agent-upgrade story is a converge that
// restarts the agent, so an upgraded fleet paid it on every host at once.

// converged builds a desired state that is already satisfied, so converging it is
// clean and the marker is written.
func convergedState(t *testing.T) (types.DesiredState, json.RawMessage) {

	t.Helper()

	path := filepath.Join(t.TempDir(), "managed")
	if err := os.WriteFile(path, []byte("managed"), 0o644); err != nil {
		t.Fatal(err)
	}
	desired := types.DesiredState{Files: []types.File{{Name: "managed", Path: path, Content: "managed"}}}
	return desired, statePayload(map[string]interface{}{"state": desired, "fast": true})
}

// TestTheCleanStateMarkerSurvivesARestart converges clean, which writes the
// marker, then reads it back through a cold cache over the same directory - the
// restart an agent actually performs.
func TestTheCleanStateMarkerSurvivesARestart(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		t.Fatal(err)
	}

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
//
// Rewrite the marker as an older agent would have left it, keeping the
// hash.
func TestAMarkerFromAnotherBuildIsDiscarded(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)

	t.Cleanup(func() { cleanStateHash.dir = ""; cleanStateHash.reset() })

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		t.Fatal(err)
	}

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
	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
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
//
// Nothing to assert about a file that was never named; what matters is that
// the in-memory half still works, so the fast path is not lost in tests.
func TestWithNoStateDirectoryNothingIsPersisted(t *testing.T) {

	desired, _ := convergedState(t)

	cleanStateHash.dir = ""
	cleanStateHash.reset()
	t.Cleanup(func() { cleanStateHash.reset() })

	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		t.Fatal(err)
	}
	if !cleanStateHash.matches(cleanStateHash.hash) {
		t.Error("the in-memory clean state was not recorded")
	}
}

// The hazard the persisted marker introduces: the first dispatch a restarted
// agent receives can now *be* a fast no-op, and beacons used to be configured
// after that return - so the agent came back with no watchers at all and stayed
// that way until the desired state next changed.
//
// A restart: cold cache, cold beacon manager, and the first dispatch is a
// fast no-op.
func TestAFastNoOpStillConfiguresBeacons(t *testing.T) {

	dir := t.TempDir()
	desired, fastPayload := convergedState(t)
	desired.Beacons = []types.Beacon{{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 90}}
	fastPayload = statePayload(map[string]interface{}{"state": desired, "fast": true})

	t.Cleanup(func() {
		cleanStateHash.dir = ""
		cleanStateHash.reset()
		activeBeacons = nil
	})

	activeBeacons = newBeaconManager(nil, "agent-1", staticToken("token"))

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	if _, err := applyState(statePayload(map[string]interface{}{"state": desired})); err != nil {
		t.Fatal(err)
	}

	cleanStateHash.reset()
	cleanStateHash.persistIn(dir)
	activeBeacons = newBeaconManager(nil, "agent-1", staticToken("token"))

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
	activeBeacons = newBeaconManager(nil, "agent-1", staticToken("token"))

	if _, err := applyState(statePayload(map[string]interface{}{"state": desired, "test": true})); err != nil {
		t.Fatal(err)
	}

	activeBeacons.mu.Lock()
	watching := len(activeBeacons.beacons)
	activeBeacons.mu.Unlock()
	if watching != 0 {
		t.Errorf("a dry run configured %d beacons", watching)
	}
}

// statePayload encodes a state task the way the controlplane sends one.
//
// applyState takes the payload's bytes rather than a decoded map, because the
// hash that decides whether a converge is a no-op is a hash of what arrived. A
// test that handed it a Go value would be exercising a path production never
// takes - and the benchmarks would be measuring an encoding cheaper than the one
// a real converge pays, which is exactly what made the fast path look free.
func statePayload(payload map[string]interface{}) json.RawMessage {
	encoded, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}
	return encoded
}

// The line an operator reads first, and often the only one they read.
//
// It lands in the task's error column, and "3 of 40 resource(s) failed" names
// nothing: not a resource, not a kind, and not the skip cascade - so three
// failures blocking twelve dependents read identically to three isolated ones,
// and finding out which meant opening the report.
func TestTheConvergeSummaryNamesWhatFailed(t *testing.T) {

	result := func(id string, verdict types.Verdict) types.ResourceResult {
		return types.ResourceResult{Id: id, Verdict: verdict}
	}

	cases := []struct {
		name    string
		report  types.StateReport
		wants   []string
		unwants []string
	}{
		{
			name: "one failure names it",
			report: types.StateReport{Failed: 1, Unchanged: 39, Results: []types.ResourceResult{
				result("service.nginx", types.VerdictFailed),
			}},
			wants:   []string{"1 of 40 resources failed", "service.nginx"},
			unwants: []string{"skipped", "and "},
		},
		{
			name: "the cascade is stated, because it is the difference between three failures and fifteen",
			report: types.StateReport{Failed: 1, Skipped: 2, Unchanged: 1, Results: []types.ResourceResult{
				result("package.nginx", types.VerdictFailed),
				result("file.nginx_conf", types.VerdictSkipped),
				result("service.nginx", types.VerdictSkipped),
			}},
			wants: []string{"package.nginx", "2 more were skipped because a requisite failed"},
		},
		{
			name: "a wholesale failure does not put forty ids in one line",
			report: types.StateReport{Failed: 8, Results: []types.ResourceResult{
				result("a.1", types.VerdictFailed), result("a.2", types.VerdictFailed),
				result("a.3", types.VerdictFailed), result("a.4", types.VerdictFailed),
				result("a.5", types.VerdictFailed), result("a.6", types.VerdictFailed),
				result("a.7", types.VerdictFailed), result("a.8", types.VerdictFailed),
			}},
			wants:   []string{"a.5", "and 3 more"},
			unwants: []string{"a.6", "a.7", "a.8"},
		},
		{
			name: "one resource reads as one resource",
			report: types.StateReport{Failed: 1, Results: []types.ResourceResult{
				result("cmd.migrate", types.VerdictFailed),
			}},
			wants:   []string{"1 of 1 resource failed"},
			unwants: []string{"resources failed"},
		},
	}

	for _, one := range cases {
		t.Run(one.name, func(t *testing.T) {

			summary := convergeFailureSummary(one.report)

			for _, want := range one.wants {
				if !strings.Contains(summary, want) {
					t.Errorf("summary does not say %q:\n  %s", want, summary)
				}
			}
			for _, unwant := range one.unwants {
				if strings.Contains(summary, unwant) {
					t.Errorf("summary should not say %q:\n  %s", unwant, summary)
				}
			}
		})
	}
}

// A guard can be a heredoc, and every resource carrying one emits its line on
// every converge, so an unbounded quote would make one resource's guard the
// whole report.
func TestAGuardIsElidedRatherThanFloodingTheReport(t *testing.T) {

	long := shortGuard(strings.Repeat("test -f /very/long/path && ", 20))

	if len(long) > maximumGuardInReport+8 {
		t.Errorf("a long guard was not elided: %d characters\n  %s", len(long), long)
	}
	if !strings.HasSuffix(long, `..."`) {
		t.Errorf("an elided guard does not say it was elided: %s", long)
	}

	// Newlines collapse, so a multi-line guard cannot break the report's line
	// structure.
	if got := shortGuard("test -f /a\n  && test -f /b"); strings.Contains(got, "\n") {
		t.Errorf("a multi-line guard reached the report intact: %q", got)
	}
}
