package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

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
	apply     func(test bool) (bool, string, error)
	isService bool
	service   types.Service
}

// applyState runs a full state: it decodes the desired state from the task
// payload, orders the resources by their requisites, applies them, and returns
// a per-resource report. A truthy "test" flag makes it report what would change
// without writing anything.
func applyState(payload map[string]interface{}) (string, error) {

	test, _ := payload["test"].(bool)

	// fast marks a redundant re-dispatch (an agent reconnect / heartbeat) where
	// skipping is safe: the drift check and beacons still catch out-of-band drift.
	fast, _ := payload["fast"].(bool)

	raw, ok := payload["state"]
	if !ok {
		return "", fmt.Errorf("state task is missing its state")
	}

	blob, err := json.Marshal(raw)
	if err != nil {
		return "", err
	}

	var desired types.DesiredState
	err = json.Unmarshal(blob, &desired)
	if err != nil {
		return "", fmt.Errorf("decoding state: %w", err)
	}

	digest := sha256.Sum256(blob)
	stateHash := hex.EncodeToString(digest[:])

	// Fast path: a reconnect/heartbeat re-dispatch of the exact state we last
	// converged clean is a no-op: skip the check pass entirely. The 5-minute
	// drift check (never fast) and beacons remain the backstop for out-of-band
	// drift, so skipping here only defers correction to that window.
	if fast && !test && cleanStateHash.matches(stateHash) {
		return "no-op: desired state unchanged since last converge (fast path)", nil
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
		if report == "" {
			report = line
		} else {
			report = report + "\n" + line
		}
	}
	return report, err
}

// runState orders the resources by requisite, applies each, and reports.
func runState(desired types.DesiredState, test bool) (string, error) {

	nodes := buildNodes(desired)

	ordered, err := orderNodes(nodes)
	if err != nil {
		return "", err
	}

	changed := map[string]bool{}
	failed := map[string]bool{}
	// Skipped is its own outcome. It used to be filed into `failed`, so a report
	// whose lines read one failure and one skip summarised itself as "2 failed",
	// and the console led with a number its own detail contradicted. A skip still
	// blocks whatever requires it (blockedRequisite reads both maps), it just is
	// not counted, or reported, as a failure of its own.
	skipped := map[string]bool{}
	lines := []string{}
	anyFailed := false

	for _, node := range ordered {

		// A requisite that failed, or was itself skipped, skips this resource.
		blockedBy, why := blockedRequisite(node, failed, skipped)
		if blockedBy != "" {
			skipped[node.id] = true
			lines = append(lines, fmt.Sprintf("%s: skipped (requisite %s %s)", node.id, blockedBy, why))
			continue
		}

		// onChanges: only apply when a watched-for-change dependency changed.
		if len(node.onChanges) > 0 && !anyChanged(node.onChanges, changed) {
			lines = append(lines, fmt.Sprintf("%s: unchanged (no on_changes trigger)", node.id))
			continue
		}

		didChange, message, err := node.apply(test)
		if err != nil {
			failed[node.id] = true
			anyFailed = true
			lines = append(lines, fmt.Sprintf("%s: failed (%v)", node.id, err))
			continue
		}

		// watch: refresh a service when a watched dependency changed.
		if node.isService && anyChanged(node.watch, changed) {
			refreshed, refreshMessage, err := restartService(node.service, test)
			if err != nil {
				failed[node.id] = true
				anyFailed = true
				lines = append(lines, fmt.Sprintf("%s: failed (%v)", node.id, err))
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
		lines = append(lines, fmt.Sprintf("%s: %s", node.id, resultWord(didChange, message)))
	}

	report := strings.Join(lines, "\n")
	if len(ordered) > 0 {
		// A summary header so a partial run reads as "2 changed, 1 failed" at a
		// glance rather than a wall of same-looking lines. All four outcomes are
		// printed, and they add up to the resources in the run: a reader can check
		// the header against the lines below it, which is the point of a header.
		summary := fmt.Sprintf("summary: %d changed, %d failed, %d skipped, %d unchanged",
			len(changed), len(failed), len(skipped),
			len(ordered)-len(changed)-len(failed)-len(skipped))
		report = summary + "\n" + report
	}

	if anyFailed {
		return "", fmt.Errorf("%s", report)
	}

	return report, nil
}

func buildNodes(desired types.DesiredState) []*stateNode {

	nodes := []*stateNode{}

	for _, file := range desired.Files {
		resource := file
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyFileResource(resource, test) },
		})
	}

	for _, pkg := range desired.Packages {
		resource := pkg
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyPackageResource(resource, test) },
		})
	}

	for _, service := range desired.Services {
		resource := service
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyServiceResource(resource, test) },
			isService: true,
			service:   resource,
		})
	}

	for _, command := range desired.Commands {
		resource := command
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyCommandResource(resource, test) },
		})
	}

	// Groups before users, because the order nodes are built in is the tiebreak
	// when nothing orders them explicitly: a `user` whose primary group is declared
	// beside it (the common "a group, then a same-named user in it" pattern) would
	// otherwise be applied first, useradd would create a group of its own, and the
	// declared group's gid would not be the one the user ended up in.
	for _, group := range desired.Groups {
		resource := group
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyGroupResource(resource, test) },
		})
	}

	for _, account := range desired.Users {
		resource := account
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyUserResource(resource, test) },
		})
	}

	for _, cron := range desired.Crons {
		resource := cron
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyCronResource(resource, test) },
		})
	}

	for _, git := range desired.Gits {
		resource := git
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyGitResource(resource, test) },
		})
	}

	for _, archive := range desired.Archives {
		resource := archive
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyArchiveResource(resource, test) },
		})
	}

	for _, sysctl := range desired.Sysctls {
		resource := sysctl
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applySysctlResource(resource, test) },
		})
	}

	for _, mount := range desired.Mounts {
		resource := mount
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyMountResource(resource, test) },
		})
	}

	for _, module := range desired.KernelModules {
		resource := module
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyKernelModuleResource(resource, test) },
		})
	}

	for _, line := range desired.Lines {
		resource := line
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyLineInFileResource(resource, test) },
		})
	}

	for _, block := range desired.Blocks {
		resource := block
		nodes = append(nodes, &stateNode{
			id:        resource.Id(),
			require:   resource.Require,
			watch:     resource.Watch,
			onChanges: resource.OnChanges,
			apply:     func(test bool) (bool, string, error) { return applyBlockInFileResource(resource, test) },
		})
	}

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
