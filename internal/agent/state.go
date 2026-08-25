package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// cleanStateHash remembers the hash of the last desired state that converged
// clean, so a redundant "fast" re-dispatch of the exact same state can skip the
// whole check pass. It is read and written only from the task-handling
// goroutine, but is package-global, so a mutex guards it.
// note: in-memory, lost on agent restart, then the next converge full-passes.
var cleanStateHash = &stateHashCache{}

type stateHashCache struct {
	mu   sync.Mutex
	hash string
}

func (c *stateHashCache) matches(hash string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hash != "" && c.hash == hash
}

func (c *stateHashCache) set(hash string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.hash = hash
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
func applyState(payload map[string]interface{}) (types.StateReport, error) {

	test, _ := payload["test"].(bool)

	// fast marks a redundant re-dispatch (an agent reconnect / heartbeat) where
	// skipping is safe: the drift check and beacons still catch out-of-band drift.
	fast, _ := payload["fast"].(bool)

	raw, ok := payload["state"]
	if !ok {
		return types.StateReport{}, fmt.Errorf("state task is missing its state")
	}

	blob, err := json.Marshal(raw)
	if err != nil {
		return types.StateReport{}, err
	}

	var desired types.DesiredState
	err = json.Unmarshal(blob, &desired)
	if err != nil {
		return types.StateReport{}, fmt.Errorf("decoding state: %w", err)
	}

	digest := sha256.Sum256(blob)
	stateHash := hex.EncodeToString(digest[:])

	// Fast path: a reconnect/heartbeat re-dispatch of the exact state we last
	// converged clean is a no-op: skip the check pass entirely. The 5-minute
	// drift check (never fast) and beacons remain the backstop for out-of-band
	// drift, so skipping here only defers correction to that window.
	if fast && !test && cleanStateHash.matches(stateHash) {
		return types.StateReport{Text: "no-op: desired state unchanged since last converge (fast path)"}, nil
	}

	// A dry run reports what resources would change; it does not reconfigure the
	// live beacon watchers.
	if !test && activeBeacons != nil {
		activeBeacons.configure(desired.Beacons)
	}

	report, err := runState(desired, test)

	// A successful converge means the system now matches this desired state, so
	// an identical fast re-dispatch can skip. A failure or dry run must not cache.
	if err == nil && !test {
		cleanStateHash.set(stateHash)
	}

	// Append the beacon note after the resource report (not before), so the
	// report leads with the converge summary and a task's first line stays
	// meaningful rather than always reading "beacons: N configured".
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
func runState(desired types.DesiredState, test bool) (types.StateReport, error) {

	nodes := buildNodes(desired)

	ordered, err := orderNodes(nodes)
	if err != nil {
		return types.StateReport{}, err
	}

	changed := map[string]bool{}
	failed := map[string]bool{}
	// Skipped is its own outcome. It used to be filed into `failed`, so a report
	// whose lines read one failure and one skip summarised itself as "2 failed",
	// and the console led with a number its own detail contradicted. A skip still
	// blocks whatever requires it (blockedRequisite reads both maps), it just is
	// not counted, or reported, as a failure of its own.
	skipped := map[string]bool{}

	report := types.StateReport{Results: make([]types.ResourceResult, 0, len(ordered))}

	record := func(result types.ResourceResult) {
		report.Results = append(report.Results, result)
	}

	for _, node := range ordered {

		started := time.Now()
		since := func() int64 { return time.Since(started).Milliseconds() }

		// on_fail is the mirror of on_changes against the failed set: this resource
		// runs *because* something failed, so a failed requisite is its trigger
		// rather than its blocker, and it must be considered before the skip check
		// below would drop it. It is what lets a converge roll back or raise an
		// alarm itself instead of leaving an operator to notice.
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
			didChange, message, err := node.apply(test)
			if err != nil {
				// A handler that itself fails is a failure, but it must not be
				// counted as the failure it was answering.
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

		// A requisite that failed, or was itself skipped, skips this resource.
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

		// Guards, on every kind rather than only on `command`. A satisfied guard is
		// an unchanged no-op, never a skip: skipped is reserved for a resource
		// blocked by a failed requisite, and conflating the two would make the
		// four-way count lie about why a resource did nothing.
		if reason := guardSkips(node.guards); reason != "" {
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictUnchanged,
				Reason:     reason,
				DurationMs: since(),
			})
			continue
		}

		// onChanges: only apply when a watched-for-change dependency changed.
		if len(node.onChanges) > 0 && !anyChanged(node.onChanges, changed) {
			record(types.ResourceResult{
				Id:         node.id,
				Verdict:    types.VerdictUnchanged,
				Reason:     "no on_changes trigger",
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

		// watch: refresh a service when a watched dependency changed.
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
			if refreshed {
				didChange = true
				message = refreshMessage
			}
		}

		if didChange {
			changed[node.id] = true
		}

		// An applier reports a diff by appending it to its message after a
		// newline (a `file` whose body differs). Splitting it out here is what
		// turns it from prose the console has to sniff for into a field it can
		// render, on a real converge as much as on a dry run.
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
		// The report goes back with the error rather than inside it. A converge
		// where nine resources changed and one failed used to put the whole thing
		// in the task's error field and leave result empty, so the console had a
		// failure with no detail and the detail with no home.
		return report, fmt.Errorf("%d of %d resource(s) failed", report.Failed, report.Total())
	}

	return report, nil
}

// guardSkips reports why a resource's guards say it need not run, or "" when
// nothing stands in its way. The reasons read the way `command`'s always have,
// so a report does not gain a second vocabulary for the same idea.
func guardSkips(guards types.Requisites) string {

	if guards.Creates != "" {
		if _, err := os.Stat(guards.Creates); err == nil {
			return "creates exists"
		}
	}
	if guards.Unless != "" && runGuard(guards.Unless) {
		return "unless"
	}
	if guards.OnlyIf != "" && !runGuard(guards.OnlyIf) {
		return "only_if"
	}
	return ""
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
func renderReport(report types.StateReport) string {

	if len(report.Results) == 0 {
		return ""
	}

	lines := make([]string, 0, len(report.Results)+1)
	// All four outcomes are printed, and they add up to the resources in the
	// run: a reader can check the header against the lines below it, which is the
	// point of a header.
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
func buildNodes(desired types.DesiredState) []*stateNode {

	nodes := []*stateNode{}

	nodes = appendNode(nodes, desired.Files, func(r types.File, node *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyFileResource(r, test, node.recordChange) }
	})
	// Repositories before packages, for the same reason groups come before users
	// below: node order is the tiebreak when nothing orders two resources
	// explicitly, and a package from a third-party repository declared beside it
	// would otherwise be attempted before the repository it comes from exists.
	nodes = appendNode(nodes, desired.PkgRepos, func(r types.PkgRepo, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyPkgRepoResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Packages, func(r types.Package, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applyPackageResource(r, test) }
	})
	nodes = appendNode(nodes, desired.Services, func(r types.Service, node *stateNode) applyFunc {
		// Marked as a service on the node so a `watch` pointing at it restarts it
		// rather than only re-running its check.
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
	nodes = appendNode(nodes, desired.SystemdUnits, func(r types.SystemdUnit, _ *stateNode) applyFunc {
		return func(test bool) (bool, string, error) { return applySystemdUnitResource(r, test) }
	})

	return nodes
}

// orderNodes returns the nodes in an order that respects every requisite (a
// referenced resource is applied before the one that references it). It errors
// on an unknown requisite reference or a dependency cycle.
func orderNodes(nodes []*stateNode) ([]*stateNode, error) {

	byId := map[string]*stateNode{}
	for _, node := range nodes {
		byId[node.id] = node
	}

	remaining := map[string]bool{}
	for _, node := range nodes {
		remaining[node.id] = true
	}

	dependencies := func(node *stateNode) []string {
		combined := []string{}
		combined = append(combined, node.require...)
		combined = append(combined, node.watch...)
		combined = append(combined, node.onChanges...)

		for _, dependency := range combined {
			if _, known := byId[dependency]; !known {
				return nil
			}
		}
		return combined
	}

	for _, node := range nodes {
		if dependencies(node) == nil {
			return nil, fmt.Errorf("resource %s references an unknown requisite", node.id)
		}
	}

	ordered := []*stateNode{}
	for len(remaining) > 0 {

		progressed := false

		// Walk nodes in declaration order and emit any whose dependencies are
		// already satisfied, so independent resources keep a stable order.
		for _, node := range nodes {
			if !remaining[node.id] {
				continue
			}
			if !dependenciesSatisfied(node, remaining) {
				continue
			}

			ordered = append(ordered, node)
			delete(remaining, node.id)
			progressed = true
		}

		if !progressed {
			return nil, fmt.Errorf("requisite cycle among resources")
		}
	}

	return ordered, nil
}

func dependenciesSatisfied(node *stateNode, remaining map[string]bool) bool {

	combined := []string{}
	combined = append(combined, node.require...)
	combined = append(combined, node.watch...)
	combined = append(combined, node.onChanges...)

	for _, dependency := range combined {
		if remaining[dependency] {
			return false
		}
	}

	return true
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
