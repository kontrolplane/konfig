package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/internal/version"
	"github.com/kontrolplane/konfig/pkg/types"
)

// cleanStateHash remembers the hash of the last desired state that converged
// clean, so a redundant "fast" re-dispatch of the exact same state can skip the
// whole check pass. It is read and written only from the task-handling
// goroutine, but is package-global, so a mutex guards it.
//
// It is persisted beside the identity key, because in memory it was lost on every
// agent restart and the next converge full-passed. That is a cost the fleet pays
// exactly when it can least afford it: the agent-upgrade story is a converge that
// restarts the agent, so an upgraded fleet did its most expensive converge on
// every host at once, and a host that merely rebooted paid the same.
//
// It is keyed on the agent's own build, and a hash written by a different build
// is discarded rather than trusted. This does mean an upgraded agent full-passes
// once, which is the very case the persistence was asked for - and it is the right
// answer anyway: "this host matches this state" is a claim about what *this* code
// checks, and a release that changes what a resource converges (a `sysctl` that
// learns to persist, a `recurse` that learns to diff) would otherwise skip the
// converge that applies the new meaning and report the host as converged. The
// upgrade pass costs one local check pass per host - no controlplane round trip,
// no network, and the same work the 5-minute drift check does regardless - which
// is a price worth paying once per release rather than once per restart.
const convergedStateFile = "converged.json"

var cleanStateHash = &stateHashCache{}

// storedConvergedState is what the file holds. The build is recorded alongside
// the hash so a hash from another binary can be recognised as such; a bare hash
// would be indistinguishable from one this build wrote.
type storedConvergedState struct {
	Hash  string `json:"hash"`
	Build string `json:"build"`
}

type stateHashCache struct {
	mu   sync.Mutex
	hash string
	// dir is where the hash is persisted, empty until the agent points the cache
	// at its state directory. Unit tests leave it empty and the cache stays in
	// memory, which mirrors activeBeacons and activeFileSource being nil in
	// tests: converging a state in a test must not write into a developer's home.
	dir string
}

// persistIn points the cache at the agent's state directory and reads back what
// a previous process left there. Called once at start-up, with the directory the
// identity already resolved, so the hash lands beside the key rather than
// resolving a second opinion about where the agent's state lives.
//
// Absent on first boot, which is not worth a line in the log.
func (c *stateHashCache) persistIn(dir string) {

	c.mu.Lock()
	defer c.mu.Unlock()

	c.dir = dir

	blob, err := os.ReadFile(filepath.Join(dir, convergedStateFile))
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			slog.Warn("cannot read the converged-state marker; the next converge will full-pass",
				slog.Any("error", err))
		}
		return
	}

	var stored storedConvergedState
	if err := json.Unmarshal(blob, &stored); err != nil {
		slog.Warn("the converged-state marker is unreadable; the next converge will full-pass",
			slog.Any("error", err))
		return
	}

	if stored.Build != agentBuild() {
		slog.Info("the converged-state marker was written by another build; converging in full once",
			slog.String("marker", stored.Build), slog.String("agent", agentBuild()))
		return
	}

	c.hash = stored.Hash
}

func (c *stateHashCache) matches(hash string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hash != "" && c.hash == hash
}

// set records the state this agent last converged clean. An unchanged hash is
// not rewritten: a converge of an unchanged state is the common case, and
// rewriting the same bytes every time would put a pointless write on the
// drift-check path. A write failure is never fatal, exactly as it is not for
// the identity key: the agent keeps converging and merely full-passes after a
// restart, which is what it did before this existed.
func (c *stateHashCache) set(hash string) {

	c.mu.Lock()
	defer c.mu.Unlock()

	if c.hash == hash {
		return
	}
	c.hash = hash

	if c.dir == "" {
		return
	}

	blob, err := json.Marshal(storedConvergedState{Hash: hash, Build: agentBuild()})
	if err != nil {
		return
	}
	if err := os.WriteFile(filepath.Join(c.dir, convergedStateFile), append(blob, '\n'), 0o600); err != nil {
		slog.Warn("cannot persist the converged-state marker; the next restart will full-pass",
			slog.Any("error", err))
	}
}

// reset forgets the clean state, so the next converge runs a full check pass.
//
// In-memory only: the marker on disk is left alone, because what this
// invalidates is the claim "this host currently matches that state", and a
// restart re-reads the marker and full-passes once anyway.
//
// Called whenever something has happened that the hash cannot see: a converge
// that failed, a dry run that found drift, and any ad-hoc task that mutates the
// host outside a state run. That last one is the quiet case - `konfig run` can
// stop a managed service or rewrite a managed file, and without this the agent
// would go on claiming the host was converged until the next drift check.
func (c *stateHashCache) reset() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.hash = ""
}

// agentBuild identifies the code that made the "this host matches that state"
// claim. Version alone would be too coarse - a release binary and a local build
// of the same tag would agree - so the commit and the build date are in it too,
// which means a `make build` during development invalidates the marker rather
// than letting a semantics change ride an old one.
func agentBuild() string {

	info := version.Current()

	build := info.Version + "/" + info.Commit + "/" + info.Date
	if info.Modified {
		build += "+modified"
	}
	return build
}

// stateNode is one resource in a state run: its id, requisites, and how to
// apply it. isService marks resources a watch requisite can refresh (restart).
type stateNode struct {
	id        string
	require   []string
	watch     []string
	onChanges []string
	onFail    []string
	guards    types.Requisites
	apply     applyFunc
	isService bool
	service   types.Service
	// changes is what the resource moved, field by field. An applier fills it
	// through recordChange during apply; a kind that has not been taught to
	// report yet simply leaves it empty, which reads as "changed" with no detail
	// rather than as a wrong detail.
	changes []types.Change
}

// recordChange notes one field this resource moved. Called by an applier while
// it applies, so the structured result carries what actually changed rather than
// only that something did.
func (n *stateNode) recordChange(field, from, to string) {
	n.changes = append(n.changes, types.Change{Field: field, From: from, To: to})
}

// applyState runs a full state: it decodes the desired state from the task
// payload, orders the resources by their requisites, applies them, and returns
// a structured per-resource report. A truthy "test" flag makes it report what
// would change without writing anything.
// fast marks a redundant re-dispatch, an agent reconnect or heartbeat, where
// skipping is safe: a re-dispatch of the exact state last converged clean skips
// the check pass entirely, and the five-minute drift check (never fast) and the
// beacons remain the backstop, so skipping only defers correction to that
// window. Only a successful converge caches the hash, since a failure or a dry
// run proves nothing about what the host now matches.
//
// Beacons are configured before the fast path rather than after it. They are
// the backstop the fast path leans on, and once the clean-state hash survives a
// restart the first dispatch a restarted agent receives can itself be a fast
// no-op - which used to mean an agent came back with no watchers at all and
// stayed that way until the desired state next changed. configure() is a map
// rebuild preserving each surviving beacon's observed state, so running it on a
// no-op costs nothing and re-baselines nothing. A dry run still leaves the live
// watchers alone: it reports what would change, and reconfiguring what the host
// actually watches is a change. The beacon note is appended after the resource
// report so a task's first line stays the converge summary rather than always
// reading "beacons: N configured".
func applyState(raw json.RawMessage) (types.StateReport, error) {

	// The state stays as bytes through the decode.
	//
	// This used to take an already-decoded map, marshal it back to bytes to get
	// something to hash, and unmarshal those bytes into a DesiredState - so three
	// full representations of one state coexisted, on the process with the
	// smallest memory budget in the system, for a path whose whole promise is
	// that an unchanged converge is nearly free. Measured at 27.8 KB and 33
	// allocations per call before this, for what the comment above calls a hash
	// compare with no filesystem work.
	//
	// Hashing the bytes that arrived is also more honest than hashing a
	// re-serialisation of them: a re-encode can reorder or renormalise, and the
	// hash is what decides whether a host is left alone.
	var envelope struct {
		Test  bool            `json:"test"`
		Fast  bool            `json:"fast"`
		State json.RawMessage `json:"state"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return types.StateReport{}, fmt.Errorf("decoding state task: %w", err)
	}

	test := envelope.Test
	fast := envelope.Fast

	if len(envelope.State) == 0 {
		return types.StateReport{}, fmt.Errorf("state task is missing its state")
	}

	digest := sha256.Sum256(envelope.State)
	stateHash := hex.EncodeToString(digest[:])

	// The no-op is decided before the state is decoded.
	//
	// The hash is over the bytes, so nothing about that decision needs a
	// DesiredState - and for a fleet whose configuration has not changed, this is
	// the branch nearly every converge takes. Decoding the whole state first made
	// the fast path allocate a full object graph to then throw it away, which is
	// most of what a "hash compare, no filesystem work" was actually costing.
	//
	// Beacons still have to be configured, for the reason set out above: they are
	// the backstop the fast path leans on, and a restarted agent whose first
	// dispatch is a fast no-op would otherwise come back watching nothing. Only
	// that one field is decoded here, which is a handful of small structs rather
	// than every resource on the host.
	if fast && !test && cleanStateHash.matches(stateHash) {
		if activeBeacons != nil {
			var watched struct {
				Beacons []types.Beacon `json:"beacons,omitempty"`
			}
			if err := json.Unmarshal(envelope.State, &watched); err != nil {
				return types.StateReport{}, fmt.Errorf("decoding state: %w", err)
			}
			activeBeacons.configure(watched.Beacons)
		}
		return types.StateReport{Text: "no-op: desired state unchanged since last converge (fast path)"}, nil
	}

	var desired types.DesiredState
	if err := json.Unmarshal(envelope.State, &desired); err != nil {
		return types.StateReport{}, fmt.Errorf("decoding state: %w", err)
	}

	if !test && activeBeacons != nil {
		activeBeacons.configure(desired.Beacons)
	}

	report, err := runState(desired, test)

	// Success caches; anything else forgets.
	//
	// Only caching on success was already right, but leaving the *previous* claim
	// standing on failure was not. A state that converged clean, then failed
	// transiently on its next run - a repository down, a service that would not
	// start, a path gone read-only - kept the hash from the run that worked. The
	// next fast dispatch of that same state then matched it and returned "no-op:
	// desired state unchanged since last converge" for a host it had just been
	// unable to converge, and the controlplane recorded that task completed and
	// credited the host with the commit it had failed to apply.
	//
	// A dry run that finds drift disproves the claim too: the marker says "this
	// host matches this state", and a test run reporting changes is direct
	// evidence it does not, even though the run itself wrote nothing.
	switch {
	case err != nil:
		cleanStateHash.reset()
	case test && report.Changed > 0:
		cleanStateHash.reset()
	case !test:
		cleanStateHash.set(stateHash)
	}

	if err == nil && len(desired.Beacons) > 0 {
		line := fmt.Sprintf("beacons: %d configured", len(desired.Beacons))
		if report.Text == "" {
			report.Text = line
		} else {
			report.Text = report.Text + "\n" + line
		}
	}
	return report, err
}

// runState orders the resources by requisite, applies each, and reports.
//
// It returns a structured report and, separately, whether anything failed. The
// text is derived from the structure rather than the other way round: a consumer
// that wants "which resources changed and what moved" reads Results, and one
// that wants a paragraph reads Text, and neither has to parse the other.
// Skipped is its own outcome. It used to be filed into failed, so a report whose
// lines read one failure and one skip summarised itself as "2 failed" and the
// console led with a number its own detail contradicted. A skip still blocks
// whatever requires it, since blockedRequisite reads both maps; it simply is
// not counted, or reported, as a failure of its own.
//
// The requisites are evaluated in a fixed order. on_fail comes first: it is the
// mirror of on_changes against the failed set, so this resource runs because
// something failed and a failed requisite is its trigger rather than its
// blocker - which is what lets a converge roll back or raise an alarm itself
// instead of leaving an operator to notice, and it has to be considered before
// the skip check would drop it. A handler that itself fails is a failure, but
// must not be counted as the failure it was answering. Then a requisite that
// failed, or was itself skipped, skips this resource. Then the guards, carried
// by every kind rather than only by `command`: a satisfied guard is an
// unchanged no-op and never a skip, because skipped is reserved for a resource
// blocked by a failed requisite and conflating the two would make the four-way
// count lie about why a resource did nothing. Last come on_changes, which
// applies only when a watched-for-change dependency changed, and watch, which
// refreshes a service when a watched dependency changed.
//
// An applier reports a diff by appending it to its message after a newline, as
// a `file` whose body differs does. Splitting it out here turns it from prose
// the console has to sniff for into a field it can render, on a real converge
// as much as on a dry run. The report travels back beside the error rather than
// inside it: a converge where nine resources changed and one failed used to put
// the whole thing in the task's error field and leave result empty, so the
// console had a failure with no detail and the detail with no home.
func runState(desired types.DesiredState, test bool) (types.StateReport, error) {

	// Per-run caches start empty. Both are snapshots of the host that this run is
	// about to change, so they are scoped to the run rather than given a TTL:
	// keeping them across converges would answer a later run with an earlier
	// host, and rebuilding them per resource is what made `package` the most
	// expensive kind in the product by an order of magnitude.
	convergePackages.reset()
	convergeUnits.reset()
	refreshedThisRun = false

	nodes := buildNodes(desired)

	ordered, err := orderNodes(nodes)
	if err != nil {
		return types.StateReport{}, err
	}

	changed := map[string]bool{}
	failed := map[string]bool{}
	skipped := map[string]bool{}

	report := types.StateReport{Results: make([]types.ResourceResult, 0, len(ordered))}

	record := func(result types.ResourceResult) {
		report.Results = append(report.Results, result)
	}

	for _, node := range ordered {

		started := time.Now()
		since := func() int64 { return time.Since(started).Milliseconds() }

		if len(node.onFail) > 0 {
			if !anyChanged(node.onFail, failed) {
				record(types.ResourceResult{
					Id:         node.id,
					Verdict:    types.VerdictUnchanged,
					Reason:     "no on_fail trigger",
					DurationMs: since(),
				})
				continue
			}
			// Guards bind here too. They are carried by every kind rather than
			// only by `command`, and this branch used to return before they were
			// ever consulted - so `unless` and `only_if` on a rollback handler
			// were silently ignored, and a handler with `creates` pointing at a
			// stamp it had already written ran again on every failure.
			if reason := guardSkips(node.guards); reason != "" {
				record(types.ResourceResult{
					Id:         node.id,
					Verdict:    types.VerdictUnchanged,
					Reason:     reason,
					DurationMs: since(),
				})
				continue
			}

			didChange, message, err := node.apply(test)
			if err != nil {
				failed[node.id] = true
				record(types.ResourceResult{
					Id: node.id, Verdict: types.VerdictFailed, Reason: err.Error(), DurationMs: since(),
				})
				continue
			}
			if didChange {
				changed[node.id] = true
			}
			reason, diff := splitDiff(message)
			verdict := types.VerdictUnchanged
			if didChange {
				verdict = types.VerdictChanged
			}
			record(types.ResourceResult{
				Id: node.id, Verdict: verdict, Reason: reason, Diff: diff,
				Changes: node.changes, DurationMs: since(),
			})
			continue
		}

		blockedBy, why := blockedRequisite(node, failed, skipped)
		if blockedBy != "" {
			skipped[node.id] = true
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictSkipped,
				Reason:     fmt.Sprintf("requisite %s %s", blockedBy, why),
				DurationMs: since(),
			})
			continue
		}

		// on_changes before the guards, because the guards cost a fork.
		//
		// guardSkips runs `unless` and `only_if` through `sh -c`. A resource
		// carrying both a guard and an on_changes whose trigger did not fire was
		// never going to run, and paid a process spawn on every converge to
		// establish that - 288 wasted forks per resource per host per day at the
		// five-minute drift cadence, on the most frequently executed path in the
		// product. Both orders report `unchanged`; only the Reason differs.
		if len(node.onChanges) > 0 && !anyChanged(node.onChanges, changed) {
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictUnchanged,
				Reason:     "no on_changes trigger",
				DurationMs: since(),
			})
			continue
		}

		if reason := guardSkips(node.guards); reason != "" {
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictUnchanged,
				Reason:     reason,
				DurationMs: since(),
			})
			continue
		}

		didChange, message, err := node.apply(test)
		if err != nil {
			failed[node.id] = true
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictFailed,
				Reason:     err.Error(),
				DurationMs: since(),
			})
			continue
		}

		if node.isService && anyChanged(node.watch, changed) {
			refreshed, refreshMessage, err := restartService(node.service, test)
			if err != nil {
				failed[node.id] = true
				record(types.ResourceResult{
					Id:         node.id,
					Verdict:    types.VerdictFailed,
					Reason:     err.Error(),
					DurationMs: since(),
				})
				continue
			}
			// Appended, not assigned. Overwriting lost whatever the applier had
			// already reported: a service that was started and enabled by this
			// same run, and then refreshed because a watched file moved, reported
			// only "restarted (watch)" - so the enablement change that genuinely
			// happened vanished from the report.
			if refreshed {
				didChange = true
				if message == "" {
					message = refreshMessage
				} else {
					message = message + "; " + refreshMessage
				}
			}
		}

		if didChange {
			changed[node.id] = true
		}

		reason, diff := splitDiff(message)
		verdict := types.VerdictUnchanged
		if didChange {
			verdict = types.VerdictChanged
		}
		record(types.ResourceResult{
			Id:         node.id,
			Verdict:    verdict,
			Reason:     reason,
			Diff:       diff,
			Changes:    node.changes,
			DurationMs: since(),
		})
	}

	report.Changed = len(changed)
	report.Failed = len(failed)
	report.Skipped = len(skipped)
	report.Unchanged = len(ordered) - len(changed) - len(failed) - len(skipped)
	report.Text = renderReport(report)

	if report.AnyFailed() {
		return report, errors.New(convergeFailureSummary(report))
	}

	return report, nil
}

// guardSkips reports why a resource's guards say it need not run, or "" when
// nothing stands in its way. The reasons read the way `command`'s always have,
// so a report does not gain a second vocabulary for the same idea.
//
// The guard itself is named, not just its kind. This is the single most
// frequently produced line in the product - every guarded resource emits one on
// every converge, which is 288 a day per resource at the drift cadence - and
// "unchanged (unless)" told an operator nothing: not which command ran, not
// what it answered, and nothing to check by hand. Naming it is what makes the
// line worth reading, and the elision keeps a heredoc guard from flooding the
// report it appears in.
func guardSkips(guards types.Requisites) string {

	if guards.Creates != "" {
		if _, err := os.Stat(guards.Creates); err == nil {
			return "creates " + guards.Creates + " already exists"
		}
	}
	if guards.Unless != "" && runGuard(guards.Unless) {
		return "unless " + shortGuard(guards.Unless) + " succeeded"
	}
	if guards.OnlyIf != "" && !runGuard(guards.OnlyIf) {
		return "only_if " + shortGuard(guards.OnlyIf) + " did not succeed"
	}
	return ""
}

// maximumGuardInReport bounds how much of a guard command a report line quotes.
// A guard is often one short test; it can also be a heredoc, and every resource
// carrying one emits this line on every converge.
const maximumGuardInReport = 60

// shortGuard renders a guard for a report line: quoted, on one line, and
// elided past the bound so the report stays readable.
func shortGuard(guard string) string {

	collapsed := strings.Join(strings.Fields(guard), " ")

	if len(collapsed) > maximumGuardInReport {
		collapsed = collapsed[:maximumGuardInReport] + "..."
	}

	return strconv.Quote(collapsed)
}

// convergeFailureSummary is what lands in the task's error column, and is often
// the only thing an operator reads.
//
// It used to be "%d of %d resource(s) failed", which names nothing: not a
// resource, not a kind, and not the skip cascade - so three failures blocking
// twelve dependents read identically to three isolated ones, and finding out
// which meant opening the report. The ids are capped because a converge that
// failed wholesale would otherwise put forty of them in one line.
func convergeFailureSummary(report types.StateReport) string {

	failed := make([]string, 0, len(report.Results))
	skipped := 0
	for _, result := range report.Results {
		switch result.Verdict {
		case types.VerdictFailed:
			failed = append(failed, result.Id)
		case types.VerdictSkipped:
			skipped++
		}
	}

	summary := fmt.Sprintf("%d of %d %s failed", report.Failed, report.Total(), plural(report.Total(), "resource"))

	if named := failed; len(named) > 0 {
		if len(named) > maximumNamedFailures {
			summary += ": " + strings.Join(named[:maximumNamedFailures], ", ") +
				fmt.Sprintf(" and %d more", len(named)-maximumNamedFailures)
		} else {
			summary += ": " + strings.Join(named, ", ")
		}
	}

	if skipped > 0 {
		summary += fmt.Sprintf("; %d more %s skipped because a requisite failed",
			skipped, plural(skipped, "was", "were"))
	}

	return summary
}

// maximumNamedFailures caps the ids in the summary line. Five is enough to see
// the shape - one subsystem, or everything - without the line becoming the
// report.
const maximumNamedFailures = 5

// plural picks the form matching n. The two-word form is for irregulars.
func plural(n int, singular string, pluralForm ...string) string {
	if n == 1 {
		return singular
	}
	if len(pluralForm) > 0 {
		return pluralForm[0]
	}
	return singular + "s"
}

// splitDiff separates an applier's message from a unified diff appended to it.
// A diff always begins on its own line with a hunk header, which is what makes
// this unambiguous against a message that merely contains a newline.
func splitDiff(message string) (string, string) {

	index := strings.Index(message, "\n@@")
	if index < 0 {
		return message, ""
	}
	return strings.TrimSpace(message[:index]), strings.TrimSpace(message[index+1:])
}

// renderReport derives the flat text from the structure: the summary header
// followed by a line per resource, byte-identical to what the agent reported
// before results were structured, so a console or CLI reading prose keeps
// working while it moves to the fields.
//
// All four outcomes are printed, and they add up to the resources in the
// run: a reader can check the header against the lines below it, which is
// the point of a header.
func renderReport(report types.StateReport) string {

	if len(report.Results) == 0 {
		return ""
	}

	lines := make([]string, 0, len(report.Results)+1)
	lines = append(lines, fmt.Sprintf("summary: %d changed, %d failed, %d skipped, %d unchanged",
		report.Changed, report.Failed, report.Skipped, report.Unchanged))

	for _, result := range report.Results {
		line := result.Id + ": "
		switch result.Verdict {
		case types.VerdictFailed:
			line += fmt.Sprintf("failed (%s)", result.Reason)
		case types.VerdictSkipped:
			line += fmt.Sprintf("skipped (%s)", result.Reason)
		case types.VerdictUnchanged:
			if result.Reason != "" && result.Reason != string(types.VerdictUnchanged) {
				line += fmt.Sprintf("unchanged (%s)", result.Reason)
				break
			}
			line += "unchanged"
		default:
			if result.Reason != "" {
				line += result.Reason
				break
			}
			line += "changed"
		}
		if result.Diff != "" {
			line += "\n" + result.Diff
		}
		lines = append(lines, line)
	}

	return strings.Join(lines, "\n")
}

// applyFunc is what a resource kind does when it is its turn: report whether it
// changed anything, a human line, and an error.
type applyFunc func(test bool) (bool, string, error)

// appendNode builds the stateNode every kind needs - the id, the four requisite
// lists, the guards - so a kind's entry in buildNodes is its applier and nothing
// else. The node is passed to the builder before its applier is set, because a
// file's applier records changes into the node it will land in, and a service
// decorates the node with itself so a watch can restart it.
func appendNode[T types.Resource](nodes []*stateNode, resources []T, build func(T, *stateNode) applyFunc) []*stateNode {

	for _, resource := range resources {
		r := resource
		requisites := r.Reqs()
		node := &stateNode{
			id:        r.Id(),
			require:   requisites.Require,
			watch:     requisites.Watch,
			onChanges: requisites.OnChanges,
			onFail:    requisites.OnFail,
			guards:    requisites,
		}
		node.apply = build(r, node)
		nodes = append(nodes, node)
	}

	return nodes
}

// buildNodes turns a desired state into the graph the runner orders and applies.
//
// The order kinds are added in is the tiebreak when nothing orders two resources
// explicitly, so it is deliberate rather than the registry's: groups come before
// users, because a `user` whose primary group is declared beside it (the common
// "a group, then a same-named user in it" pattern) would otherwise be applied
// first, useradd would create a group of its own, and the declared gid would not
// be the one the user ended up in.
//
// Repositories before packages, for the same reason groups come before
// users below: node order is the tiebreak when nothing orders two resources
// explicitly, and a package from a third-party repository declared beside
// it would otherwise be attempted before the repository it comes from
// exists. Marked as a service on the node so a `watch` pointing at it
// restarts it rather than only re-running its check.
func buildNodes(desired types.DesiredState) []*stateNode {

	nodes := []*stateNode{}

	nodes = appendNode(nodes, desired.Files, func(r types.File, node *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyFileResource(r, test, node.recordChange) }
	})
	nodes = appendNode(nodes, desired.PkgRepos, func(r types.PkgRepo, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyPkgRepoResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Packages, func(r types.Package, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyPackageResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Services, func(r types.Service, node *stateNode) applyFunc {
		node.isService, node.service = true, r
		return func(test bool) (bool, string, error) { return applyServiceResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Commands, func(r types.Command, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyCommandResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Groups, func(r types.Group, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyGroupResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Users, func(r types.UserAccount, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyUserResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Crons, func(r types.Cron, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyCronResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Gits, func(r types.Git, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyGitResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Archives, func(r types.Archive, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyArchiveResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Sysctls, func(r types.Sysctl, node *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applySysctlResource(r, test, node.recordChange) }
	})
	nodes = appendNode(nodes, desired.Mounts, func(r types.Mount, node *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyMountResource(r, test, node.recordChange) }
	})
	nodes = appendNode(nodes, desired.KernelModules, func(r types.KernelModule, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyKernelModuleResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Lines, func(r types.LineInFile, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyLineInFileResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Blocks, func(r types.BlockInFile, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyBlockInFileResource(r, test) }
	})
	nodes = appendNode(nodes, desired.SystemdUnits, func(r types.SystemdUnit, node *stateNode) applyFunc {
		// A systemd_unit is refreshable, and marking it so is what makes `watch`
		// mean anything on it.
		//
		// Only `service` nodes used to set this, and the refresh below is gated on
		// it - so `systemd_unit "myapp" { watch = ["file.config"] }` parsed,
		// ordered correctly, and then did nothing when the file changed. No
		// restart, no warning, no note: the resource reported unchanged while the
		// host went on running the old config. That is precisely the failure
		// systemd_unit was introduced to close, reintroduced one level up.
		//
		// The synthesized Service carries the unit's real name - the one with the
		// type suffix systemd expects - so restartService drives the same unit the
		// applier just wrote.
		node.isService = true
		node.service = types.Service{Name: r.UnitName(), Ensure: r.State}
		return func(test bool) (bool, string, error) { return applySystemdUnitResource(r, test) }
	})

	return nodes
}

// orderNodes returns the nodes in an order that respects every requisite (a
// referenced resource is applied before the one that references it). It errors
// on an unknown requisite reference or a dependency cycle.
//
// Walk nodes in declaration order and emit any whose dependencies are
// already satisfied, so independent resources keep a stable order.
func orderNodes(nodes []*stateNode) ([]*stateNode, error) {

	byId := map[string]*stateNode{}
	for _, node := range nodes {
		// Two resources sharing an id used to collapse into one map entry, and
		// the second was then skipped by the ordering loop: it never applied,
		// never appeared in the report, and the converge returned success - which
		// also cached the state hash, so every later fast dispatch no-opped on a
		// host that was never fully converged.
		//
		// It is reachable from ordinary config rather than only from a
		// hand-written payload: Kind.Merge dedupes files by Path while File.Id is
		// built from Name, so two profiles declaring `file "nginx_conf"` at
		// different paths both survive the merge carrying one id. Failing the
		// whole converge is the right answer - a document that names two things
		// the same has no correct interpretation, and silently applying one of
		// them is the worst of the options.
		if _, clash := byId[node.id]; clash {
			return nil, fmt.Errorf("duplicate resource %s: two resources cannot share an id", node.id)
		}
		byId[node.id] = node
	}

	// The dependency set is built once per node rather than rebuilt on every
	// visit. The old loop re-derived it inside dependenciesSatisfied, so the
	// allocation count was passes x nodes: measured at 2.0M allocations and 32MB
	// of transient garbage for 2000 backward-declared resources, on the process
	// with the smallest memory budget in the system, before a single resource was
	// checked.
	//
	// on_fail is in the set, which it was not. It is a reverse edge - the handler
	// runs *because* its target failed - but it is still an edge, and leaving it
	// out meant a handler was ordered by nothing but the kind order in
	// buildNodes. A `file` with `on_fail = ["command.boom"]` was evaluated
	// against a failed set that did not yet contain command.boom, because files
	// are emitted before commands, so the rollback the feature exists for simply
	// did not run. Unknown references in an on_fail list were invisible for the
	// same reason: never validated, and reported forever as "no on_fail trigger".
	//
	// Note that this makes on_fail an *ordering* edge only. blockedRequisite
	// still reads require alone, so a handler is not skipped because the thing it
	// answers for failed - which would defeat the entire point.
	deps := make(map[string][]string, len(nodes))
	for _, node := range nodes {
		combined := make([]string, 0, len(node.require)+len(node.watch)+len(node.onChanges)+len(node.onFail))
		combined = append(combined, node.require...)
		combined = append(combined, node.watch...)
		combined = append(combined, node.onChanges...)
		combined = append(combined, node.onFail...)

		for _, dependency := range combined {
			if _, known := byId[dependency]; !known {
				return nil, fmt.Errorf("resource %s requires unknown resource %s", node.id, dependency)
			}
		}
		deps[node.id] = combined
	}

	// Kahn's algorithm over that set. Linear, and with no per-visit allocation:
	// each node is appended once, and each edge is walked once when its
	// dependency is emitted.
	dependents := make(map[string][]string, len(nodes))
	indegree := make(map[string]int, len(nodes))
	for _, node := range nodes {
		indegree[node.id] = len(deps[node.id])
		for _, dependency := range deps[node.id] {
			dependents[dependency] = append(dependents[dependency], node.id)
		}
	}

	// Seeded and drained in declaration order, so a document with no requisites
	// at all converges in the order it was written - which is what buildNodes'
	// kind ordering relies on, and what makes a report readable.
	ready := make([]*stateNode, 0, len(nodes))
	for _, node := range nodes {
		if indegree[node.id] == 0 {
			ready = append(ready, node)
		}
	}

	ordered := make([]*stateNode, 0, len(nodes))
	for len(ready) > 0 {
		node := ready[0]
		ready = ready[1:]
		ordered = append(ordered, node)

		for _, dependent := range dependents[node.id] {
			indegree[dependent]--
			if indegree[dependent] == 0 {
				ready = append(ready, byId[dependent])
			}
		}
	}

	if len(ordered) != len(nodes) {
		// Whatever never reached indegree zero is the cycle, and naming it is the
		// difference between a fixable error and a search through every profile
		// that merged into this state. The error used to name nothing at all.
		stuck := []string{}
		for _, node := range nodes {
			if indegree[node.id] > 0 {
				stuck = append(stuck, node.id)
			}
		}
		sort.Strings(stuck)
		return nil, fmt.Errorf("requisite cycle among resources: %s", strings.Join(stuck, " -> "))
	}

	return ordered, nil
}

// blockedRequisite reports the first requisite standing in this resource's way,
// and whether it failed or was skipped, so the line the operator reads names the
// real cause rather than calling a skip a failure.
func blockedRequisite(node *stateNode, failed, skipped map[string]bool) (string, string) {

	for _, dependency := range node.require {
		if failed[dependency] {
			return dependency, "failed"
		}
		if skipped[dependency] {
			return dependency, "was skipped"
		}
	}

	return "", ""
}

func anyChanged(ids []string, changed map[string]bool) bool {

	for _, id := range ids {
		if changed[id] {
			return true
		}
	}

	return false
}

func resultWord(changed bool, message string) string {

	if message != "" {
		return message
	}
	return changedWord(changed)
}

// changedWord renders a boolean change result as the word used in reports.
func changedWord(changed bool) string {

	if changed {
		return "changed"
	}
	return "unchanged"
}

// stringField reads a string value from an ad-hoc task payload.
func stringField(payload map[string]interface{}, key string) string {

	value, _ := payload[key].(string)
	return value
}

// boolFieldPointer reads an optional boolean from an ad-hoc task payload. Absent
// and present-but-not-a-boolean both yield nil, which is what keeps "unset" a
// distinct third state from true and false (see types.Service.Enabled).
func boolFieldPointer(payload map[string]interface{}, key string) *bool {

	value, ok := payload[key].(bool)
	if !ok {
		return nil
	}
	return &value
}
