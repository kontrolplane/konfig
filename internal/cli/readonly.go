package cli

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The read-only surfaces the CLI never got.
//
// Every route below existed with no verb in front of it, which is why the
// walkthrough told a new user to `curl` for an agent's task history and to fetch
// the enrolment token "in the web UI", in a guide that otherwise uses konfig.
// `konfig tasks <agent>` in particular is the missing "what happened on this
// host": the CLI could dispatch work to an agent and then had no way to read
// what came back.
//
// Config objects (profiles, values, modules) are listed, never written: they are
// declared in the config repo, exactly as reactors, schedules and ssh-hosts
// already are here.

// listing describes one read-only list command: where it reads from and how a
// row of it prints. Sharing this is what keeps eight commands to their
// differences rather than eight copies of parse-flags-fetch-print.
type listing struct {
	path    string
	headers string
	rows    func(data []byte, writer *tabwriter.Writer) error

	// filters registers a command's own query flags before the flag set is
	// parsed, and returns the query those flags select. A list that narrows by
	// more than a subject in the path (the audit log by action, actor and time)
	// needs it; the rest leave it nil and read exactly as before.
	filters func(fs *flag.FlagSet) func() (url.Values, error)
}

// run executes one read-only listing. A command taking a subject, as `tasks
// <agent>` does, puts it in the path.
func (l listing) run(name string, args []string) error {

	fs := flag.NewFlagSet(name, flag.ExitOnError)
	o := bindCommon(fs)
	var query func() (url.Values, error)
	if l.filters != nil {
		query = l.filters(fs)
	}
	fs.Parse(args)

	path := l.path
	if strings.Contains(path, "%s") {
		if fs.NArg() < 1 {
			return usageErrorf("usage: konfig %s <agent>", name)
		}
		path = fmt.Sprintf(path, fs.Arg(0))
	}

	if query != nil {
		values, err := query()
		if err != nil {
			return err
		}
		if encoded := values.Encode(); encoded != "" {
			path += "?" + encoded
		}
	}

	data, err := o.do("GET", path, nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, l.headers)
	if err := l.rows(data, writer); err != nil {
		return err
	}
	return writer.Flush()
}

func cmdProfiles(args []string) error {
	return listing{
		path:    "/profiles",
		headers: "NAME\tPRIORITY\tSELECTOR\tINCLUDES",
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var profiles []types.Profile
			if err := json.Unmarshal(data, &profiles); err != nil {
				return err
			}
			for _, profile := range profiles {
				fmt.Fprintf(writer, "%s\t%d\t%s\t%d\n",
					profile.Name, profile.Priority, selectorText(profile.Selector), len(profile.Includes))
			}
			return nil
		},
	}.run("profiles", args)
}

func cmdValues(args []string) error {
	return listing{
		path:    "/values",
		headers: "NAME\tPRIORITY\tSELECTOR\tKEYS",
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var values []types.Value
			if err := json.Unmarshal(data, &values); err != nil {
				return err
			}
			for _, value := range values {
				fmt.Fprintf(writer, "%s\t%d\t%s\t%s\n",
					value.Name, value.Priority, selectorText(value.Selector), strings.Join(sortedKeysAny(value.Data), ","))
			}
			return nil
		},
	}.run("values", args)
}

// cmdModules lists an organisation's modules. A required parameter reads
// differently from one with a default, which is the difference an author
// needs.
func cmdModules(args []string) error {
	return listing{
		path:    "/modules",
		headers: "NAME\tPARAMETERS",
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var modules []types.Module
			if err := json.Unmarshal(data, &modules); err != nil {
				return err
			}
			for _, module := range modules {
				parameters := make([]string, 0, len(module.Parameters))
				for _, parameter := range module.Parameters {
					if parameter.Required() {
						parameters = append(parameters, parameter.Name+" (required)")
						continue
					}
					parameters = append(parameters, fmt.Sprintf("%s=%q", parameter.Name, parameter.Value()))
				}
				fmt.Fprintf(writer, "%s\t%s\n", module.Name, strings.Join(parameters, ", "))
			}
			return nil
		},
	}.run("modules", args)
}

// cmdTasks is an agent's task history: what konfig has run on this host and how
// it went, which the walkthrough previously reached for curl to answer.
//
// Paged: the newest page of an append-only history, with the total behind
// it (see storage.MaxTasksByAgent). The error when there is one, otherwise
// the first line of the result: a converge report is many lines and a task
// list is a list, so the rest belongs to `konfig jobs` and the console.
func cmdTasks(args []string) error {
	return listing{
		path:    "/agents/%s/tasks",
		headers: "CREATED\tTYPE\tSTATUS\tID\tDETAIL",
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var listing struct {
				Items []types.Task `json:"items"`
				Total int          `json:"total"`
			}
			if err := json.Unmarshal(data, &listing); err != nil {
				return err
			}
			tasks := listing.Items
			for _, task := range tasks {
				detail := task.Error
				if detail == "" {
					detail = firstLine(task.Result)
				}
				fmt.Fprintf(writer, "%s\t%s\t%s\t%s\t%s\n",
					task.CreatedAt.Format(time.RFC3339), task.TaskType, task.Status, task.Id, detail)
			}
			return nil
		},
	}.run("tasks", args)
}

// cmdAgentProfiles is the profiles whose selector currently matches one agent,
// in the order they merge: the answer to "why is this host running that".
func cmdAgentProfiles(args []string) error {
	return listing{
		path:    "/agents/%s/profiles",
		headers: "NAME\tPRIORITY\tSELECTOR",
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var profiles []types.Profile
			if err := json.Unmarshal(data, &profiles); err != nil {
				return err
			}
			for _, profile := range profiles {
				fmt.Fprintf(writer, "%s\t%d\t%s\n", profile.Name, profile.Priority, selectorText(profile.Selector))
			}
			return nil
		},
	}.run("agent-profiles", args)
}

// cmdAgentToken prints the organisation's enrolment token, which an agent needs
// to join. Read-only here on purpose: regenerating it detaches the fleet, so it
// stays a deliberate act in the console.
//
// The bare token, so it pipes into an AGENT_TOKEN= without editing.
func cmdAgentToken(args []string) error {

	fs := flag.NewFlagSet("agent-token", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/organisation/agent-token", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var body struct {
		AgentToken string `json:"agent_token"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return err
	}
	fmt.Println(body.AgentToken)
	return nil
}

// cmdAgent shows one agent: its status, facts, and when it was last seen.
func cmdAgent(args []string) error {

	fs := flag.NewFlagSet("agent", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return usageErrorf("usage: konfig agent <id>")
	}

	data, err := o.do("GET", "/agents/"+fs.Arg(0), nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var agent types.Agent
	if err := json.Unmarshal(data, &agent); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintf(writer, "id\t%s\n", agent.Id)
	fmt.Fprintf(writer, "name\t%s\n", agent.Name)
	fmt.Fprintf(writer, "status\t%s\n", agent.Status)
	fmt.Fprintf(writer, "last seen\t%s\n", agent.LastSeen.Format(time.RFC3339))
	for _, key := range sortedKeys(agent.Facts) {
		fmt.Fprintf(writer, "%s\t%s\n", key, agent.Facts[key])
	}
	return writer.Flush()
}

// printTargets resolves what a run would reach and prints it, dispatching
// nothing: the question worth asking before a fleet-wide command rather than
// after, and the reason salt operators reach for a target preview.
//
// It matches locally with pkg/targeting - the same function the controlplane
// runs in prepareJob, not a reimplementation of it - over the agents /agents
// returns, which is already scoped to the caller's organisation. So a preview
// cannot disagree with the dispatch it precedes.
//
// The two numbers that decide whether to go ahead: how many match, and how
// many of those would actually receive the work now. Naming an id that
// matched nothing is the likeliest mistake here, and a silent omission
// would read as "that host does not qualify".
func (o *opts) printTargets(facts factList, agentIds factList) error {

	selector, err := parseFacts(facts)
	if err != nil {
		return err
	}

	data, err := o.do("GET", "/agents", nil)
	if err != nil {
		return err
	}

	var agents []types.Agent
	if err := json.Unmarshal(data, &agents); err != nil {
		return err
	}

	wanted := map[string]bool{}
	for _, id := range agentIds {
		wanted[id] = true
	}

	matched := []types.Agent{}
	for _, agent := range agents {
		if len(wanted) > 0 && !wanted[agent.Id] {
			continue
		}
		if targeting.Matches(agent.Facts, selector) {
			matched = append(matched, agent)
		}
	}

	if o.output == "json" {
		encoded, err := json.Marshal(matched)
		if err != nil {
			return err
		}
		printJSON(encoded)
		return nil
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ID\tSTATUS\tFACTS")
	online := 0
	for _, agent := range matched {
		if agent.Status == types.AgentStatusOnline {
			online++
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\n", agent.Id, agent.Status, extraFacts(agent.Facts))
	}
	if err := writer.Flush(); err != nil {
		return err
	}

	fmt.Printf("\n%d agent(s) matched, %d online\n", len(matched), online)
	for _, id := range sortedStrings(agentIds) {
		found := false
		for _, agent := range matched {
			if agent.Id == id {
				found = true
				break
			}
		}
		if !found {
			fmt.Fprintf(os.Stderr, "warning: --agent %s matched nothing (unknown id, or excluded by a --fact)\n", id)
		}
	}
	return nil
}

// sortedStrings copies and orders a list, so warnings come out stably.
func sortedStrings(values []string) []string {
	out := append([]string(nil), values...)
	sort.Strings(out)
	return out
}

// selectorText renders a selector as its requirements, or "every agent" for an
// empty one - which is the case worth being explicit about, since an empty
// selector matching everything is the same footgun the run parser guards.
func selectorText(selector types.Selector) string {

	if len(selector.Requirements) == 0 {
		return "every agent"
	}

	parts := make([]string, 0, len(selector.Requirements))
	for _, requirement := range selector.Requirements {
		value := requirement.Value
		if len(requirement.Values) > 0 {
			value = strings.Join(requirement.Values, "|")
		}
		parts = append(parts, strings.TrimSpace(fmt.Sprintf("%s %s %s", requirement.Fact, requirement.Operator, value)))
	}
	return strings.Join(parts, ", ")
}

// firstLine is a report's opening line, for a column in a list.
func firstLine(text string) string {
	if index := strings.IndexByte(text, '\n'); index >= 0 {
		return text[:index]
	}
	return text
}

// sortedKeysAny orders the keys of a value's data map.
func sortedKeysAny(data map[string]string) []string { return sortedKeys(data) }

// cmdEnrolments is the agent-identity surface: who has enrolled, who is waiting
// when the acceptance gate is on, and revoking an identity so a host must enrol
// again. Revoking one agent is what the per-agent credential buys - before it,
// cutting off a compromised host meant rotating the token every other agent in
// the organisation holds.
func cmdEnrolments(args []string) error {

	action := "list"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = args[0]
		rest = args[1:]
	}

	switch action {
	case "list", "pending":
		return enrolmentsList(action, rest)
	case "approve":
		return enrolmentsWrite("POST", rest, "approved")
	case "revoke":
		return enrolmentsWrite("DELETE", rest, "revoked")
	default:
		return usageErrorf("unknown enrolments action %q (list, pending, approve, revoke)", action)
	}
}

// enrolmentsList shows which agents have enrolled and which are waiting. It
// prints a key fingerprint rather than the key: enough to compare two hosts by
// eye, without a column nobody can read.
func enrolmentsList(action string, args []string) error {

	fs := flag.NewFlagSet("enrolments "+action, flag.ExitOnError)
	o := bindCommon(fs)
	describe(fs, synopsis{
		use:     "enrolments [list|pending|approve <agent>|revoke <agent>]",
		summary: "agent identities: who has enrolled, and who is waiting to be approved.",
		examples: []string{
			"konfig enrolments                 # every enrolled agent",
			"konfig enrolments pending         # waiting for approval",
			"konfig enrolments approve web-01",
			"konfig enrolments revoke web-01   # the host must enrol again",
		},
		notes: []string{`an agent generates a keypair on first boot and exchanges the organisation's
enrolment token for a credential of its own, once. the org token cannot then
speak for it: a second host claiming an enrolled id with a different key is
refused. approval is only required when the controlplane runs with
AGENT_ACCEPTANCE=manual; otherwise enrolment is automatic.`},
	})
	fs.Parse(args)

	path := "/agents/enrolments"
	if action == "pending" {
		path += "?status=pending"
	}

	data, err := o.do("GET", path, nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var identities []types.AgentIdentity
	if err := json.Unmarshal(data, &identities); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "AGENT\tSTATUS\tENROLLED\tKEY")
	for _, identity := range identities {
		key := identity.PublicKey
		if len(key) > 16 {
			key = key[:16] + "…"
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\t%s\n",
			identity.AgentId, identity.Status, identity.CreatedAt.Format(time.RFC3339), key)
	}
	if err := writer.Flush(); err != nil {
		return err
	}
	if len(identities) == 0 && action == "pending" {
		fmt.Println("no agents are waiting for approval")
	}
	return nil
}

// enrolmentsWrite approves or revokes an agent identity. The credential is
// returned once and never again - only its hash is stored - so an operator who
// needs to hand it to a host has this one chance.
func enrolmentsWrite(method string, args []string, verb string) error {

	fs := flag.NewFlagSet("enrolments", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return usageErrorf("usage: konfig enrolments %s <agent>", strings.ToLower(verb[:len(verb)-1]))
	}
	agentId := fs.Arg(0)

	data, err := o.do(method, "/agents/"+agentId+"/enrolment", []byte("{}"))
	if err != nil {
		return err
	}
	if o.output == "json" && len(data) > 0 {
		printJSON(data)
		return nil
	}

	var reply struct {
		Credential string `json:"credential"`
	}
	if err := json.Unmarshal(data, &reply); err == nil && reply.Credential != "" {
		fmt.Printf("%s %s\n\ncredential (shown once, store it now):\n  %s\n", agentId, verb, reply.Credential)
		return nil
	}

	fmt.Printf("%s %s\n", agentId, verb)
	return nil
}

// cmdAudit is the audit trail from the CLI, which is where compliance scripts
// live. The log was readable over the API and in the console and nowhere a cron
// job could reach it without hand-rolling a request.
//
// --since takes a duration as well as a timestamp. The API only accepts RFC3339
// (a range it can compare), and "what happened in the last day" is the question
// an operator actually types, so the conversion happens here rather than asking
// them to produce a timestamp in a shell.
//
// Paged, like every other history here: the envelope carries the total so a
// page cannot read as the whole log. The key is "entries" rather than the
// "items" the other paged routes use - this is what /audit sends, and
// reading it as "items" would print an empty table for a log that is not
// empty. Flushed before the note so the note lands under the table rather
// than above it; run() flushes again and that is harmless.
func cmdAudit(args []string) error {
	return listing{
		path:    "/audit",
		headers: "CREATED\tACTOR\tACTION\tTARGET\tOUTCOME",
		filters: func(fs *flag.FlagSet) func() (url.Values, error) {
			action := fs.String("action", "", "only this action")
			actor := fs.String("actor", "", "only this actor (a user uuid)")
			since := fs.String("since", "", "only entries after this: a duration (24h) or an RFC3339 timestamp")
			limit := fs.Int("limit", 0, "how many entries to return")
			describe(fs, synopsis{
				use:     "audit [--action <a>] [--actor <uuid>] [--since <d>]",
				summary: "who did what to which hosts, newest first.",
				examples: []string{
					"konfig audit",
					"konfig audit --since 24h",
					"konfig audit --action run_function -o json",
				},
				notes: []string{`every fan-out is attributed, including the machine ones: a schedule, a
reactor or a forge webhook appears as the actor by rule name rather than as
a user. reading the log requires a manager role.`},
			})
			return func() (url.Values, error) {
				values := url.Values{}
				if *action != "" {
					values.Set("action", *action)
				}
				if *actor != "" {
					values.Set("actor", *actor)
				}
				if *limit > 0 {
					values.Set("limit", strconv.Itoa(*limit))
				}
				if *since != "" {
					stamp, err := sinceTimestamp(*since)
					if err != nil {
						return nil, err
					}
					values.Set("since", stamp)
				}
				return values, nil
			}
		},
		rows: func(data []byte, writer *tabwriter.Writer) error {
			var page struct {
				Items []types.AuditEntry `json:"entries"`
				Total int                `json:"total"`
			}
			if err := json.Unmarshal(data, &page); err != nil {
				return err
			}
			for _, entry := range page.Items {
				fmt.Fprintf(writer, "%s\t%s\t%s\t%s\t%s\n",
					entry.CreatedAt.Format(time.RFC3339), auditActor(entry),
					entry.Action, entry.Target, entry.Outcome)
			}
			if page.Total > len(page.Items) {
				if err := writer.Flush(); err != nil {
					return err
				}
				fmt.Printf("\nshowing %d of %d; --limit for more\n", len(page.Items), page.Total)
			}
			return nil
		},
	}.run("audit", args)
}

// auditActor names who acted. A machine actor carries a label and no user id (a
// schedule, a reactor, a webhook by rule name), so falling back to the id would
// print an empty column for exactly the entries nobody can otherwise attribute.
func auditActor(entry types.AuditEntry) string {
	if entry.ActorLabel != "" {
		return string(entry.ActorKind) + ":" + entry.ActorLabel
	}
	if entry.ActorId != nil {
		return string(entry.ActorKind) + ":" + entry.ActorId.String()
	}
	return string(entry.ActorKind)
}

// sinceTimestamp turns --since into the RFC3339 the API compares against,
// accepting a duration ("24h", "30m") as well as a timestamp.
func sinceTimestamp(value string) (string, error) {

	if stamp, err := time.Parse(time.RFC3339, value); err == nil {
		return stamp.Format(time.RFC3339), nil
	}

	window, err := time.ParseDuration(value)
	if err != nil {
		return "", usageErrorf("--since %q: want a duration (24h) or an RFC3339 timestamp", value)
	}
	if window < 0 {
		window = -window
	}
	return time.Now().Add(-window).UTC().Format(time.RFC3339), nil
}
