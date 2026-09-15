package cli

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"
)

// planResource, planAgent and planReport mirror the controlplane's plan report.
// Declared here rather than in pkg/types because they are a wire shape between
// two binaries and nothing else consumes them; the field tags are the contract.
type planResource struct {
	Id     string `json:"id"`
	Action string `json:"action"`
}

type planAgent struct {
	AgentId   string         `json:"agent_id"`
	Changes   []planResource `json:"changes"`
	Unchanged int            `json:"unchanged"`
	Error     string         `json:"error,omitempty"`
}

type planReport struct {
	Ref        string      `json:"ref"`
	Sha        string      `json:"sha"`
	Agents     []planAgent `json:"agents"`
	Matched    int         `json:"matched"`
	Changed    int         `json:"changed"`
	NoBaseline int         `json:"no_baseline"`
}

// cmdPlan asks the controlplane what a git ref would change across the fleet.
//
// `konfig test` dry-runs what the controlplane already has, so a change in an
// open pull request was invisible until it merged and synced. This plans the
// branch itself: the controlplane clones the ref, renders each agent's would-be
// state with the same code a converge uses, and diffs it against the state that
// agent was last sent.
//
// The exit status is the point. It is 0 when nothing would change, so a pull
// request that says "no config drift" can prove it, and 1 when something would,
// so a CI job can require a human to read the plan before merging. That is the
// opposite polarity from `konfig test`, whose 1 means "the dry run failed" -
// here a difference is the expected outcome, not an error, and the distinction
// is what makes it usable as a gate.
//
// Not a failure of the plan, so the message says what it found rather than
// "error"; the exit code is what CI reads.
func cmdPlan(args []string) error {

	fs := flag.NewFlagSet("plan", flag.ExitOnError)
	o := bindCommon(fs)
	ref := fs.String("ref", "", "the git ref to plan: a branch, tag or commit sha")
	exitZero := fs.Bool("exit-zero", false, "exit 0 even when the ref would change something")
	describe(fs, synopsis{
		use:     "plan --ref <branch|tag|sha>",
		summary: "what a git ref would change across the fleet, before it merges.",
		examples: []string{
			"konfig plan --ref my-branch",
			"konfig plan --ref $GITHUB_SHA -o json      # for a pull request comment",
			"konfig plan --ref main --exit-zero         # report without gating",
		},
		notes: []string{`the controlplane clones the ref and renders each agent's state with the
same code a converge uses, then diffs it against the state that agent was
last sent. nothing is dispatched and no agent is contacted.

exit status is 1 when the ref would change something, so a merge can be
gated on a human reading the plan; --exit-zero reports without gating.

a plan reports resource names, never content, so it is safe to paste into
a pull request: a file whose secret changed shows as "changed", not as the
secret. use konfig test for the bodies.`},
	})
	fs.Parse(args)

	if *ref == "" {
		return usageErrorf("usage: konfig plan --ref <branch|tag|sha>")
	}

	body, err := json.Marshal(map[string]string{"ref": *ref})
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/plan", body)
	if err != nil {
		return err
	}

	var report planReport
	if err := json.Unmarshal(data, &report); err != nil {
		return err
	}

	if o.output == "json" {
		printJSON(data)
	} else {
		printPlan(report)
	}

	if *exitZero {
		return nil
	}
	if report.Changed > 0 {
		// 4, not 1: "the plan ran and found drift" and "the controlplane
		// never produced a plan" are different answers, and a gate that cannot
		// tell them apart either has to parse the output or risk reporting a
		// broken controlplane as clean.
		return differenceErrorf("%d of %d agent(s) would change", report.Changed, report.Matched)
	}
	return nil
}

// printPlan renders a plan the way a reviewer reads one: the headline first,
// then per agent, and per agent the additions before the removals.
func printPlan(report planReport) {

	sha := report.Sha
	if len(sha) > 7 {
		sha = sha[:7]
	}
	fmt.Printf("plan for %s (%s): %d of %d agent(s) would change\n", report.Ref, sha, report.Changed, report.Matched)

	if len(report.Agents) == 0 {
		fmt.Println("\nno changes: every agent is already converged to this ref")
		return
	}

	for _, agent := range report.Agents {
		fmt.Printf("\n%s:\n", agent.AgentId)
		if agent.Error != "" {
			fmt.Printf("  ! %s\n", agent.Error)
			continue
		}
		for _, change := range agent.Changes {
			fmt.Printf("  %s %s\n", planMarker(change.Action), change.Id)
		}
		if agent.Unchanged > 0 {
			fmt.Printf("  (%d unchanged)\n", agent.Unchanged)
		}
	}

	if report.NoBaseline > 0 {
		fmt.Fprintf(os.Stderr, "\n%d agent(s) have never converged, so this ref could not be compared against them.\n", report.NoBaseline)
	}
}

// planMarker is the one-character prefix for an action, chosen to read the way a
// diff does so the shape of a plan is legible before the words are.
func planMarker(action string) string {
	switch strings.ToLower(action) {
	case "added":
		return "+"
	case "removed":
		return "-"
	default:
		return "~"
	}
}
