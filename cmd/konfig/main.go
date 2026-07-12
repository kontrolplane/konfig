// Command konfig is the CLI for the konfig controlplane: targeted execution,
// state apply, and inspection over the controlplane HTTP API.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	command := os.Args[1]
	args := os.Args[2:]

	var err error
	switch command {
	case "login":
		err = cmdLogin(args)
	case "agents":
		err = cmdAgents(args)
	case "state":
		err = cmdState(args)
	case "run":
		err = cmdRun(args)
	case "jobs":
		err = cmdJobs(args)
	case "events":
		err = cmdEvents(args)
	case "reactors":
		err = cmdReactors(args)
	case "orchestrations":
		err = cmdOrchestrations(args)
	case "schedules":
		err = cmdSchedules(args)
	case "apply":
		err = cmdApply(args)
	case "test":
		err = cmdTest(args)
	case "files":
		err = cmdFiles(args)
	case "git-source":
		err = cmdGitSource(args)
	case "completion":
		err = cmdCompletion(args)
	case "-h", "--help", "help":
		usage()
		return
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", command)
		usage()
		os.Exit(2)
	}

	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `konfig: controlplane CLI

usage:
  konfig login --user <u> --password <p>        get a token via basic auth, save it
  konfig agents                                 list agents
  konfig state <agent>                          show an agent's desired state
  konfig run --fact role=web <function> [args]  targeted execution
  konfig jobs [id]                              list jobs, or show one
  konfig events                                 tail fleet events (Ctrl-C to stop)
  konfig reactors                               list event→action rules
  konfig reactors add <name> --on <cat.event> --action <converge|run|webhook> [--function <fn>] [--webhook <url>]
  konfig reactors rm <name>                     delete a reactor
  konfig orchestrations                         list orchestrations
  konfig orchestrations add -f <file.json>      create an orchestration
  konfig orchestrations run <name>              run one and follow its steps
  konfig orchestrations runs [id]               list runs, or show one
  konfig orchestrations rm <name>               delete an orchestration
  konfig schedules                              list cron schedules
  konfig schedules add -f <file.json>           create a schedule
  konfig schedules rm <name>                    delete a schedule

functions: ping | command <cmd> | package <name> [absent] | service <name> [stopped] | file <path> | converge
  konfig apply -f <file> --agent <id>           push a config document
  konfig apply --profile <name>                 converge a profile now
  konfig test --agent <id> | --profile <name>   dry-run (what would change)
  konfig files                                  list file-store artifacts
  konfig files put <name> [-f <path>]           upload an artifact (stdin if no -f)
  konfig files get <name>                       print an artifact's content
  konfig files rm <name>                        delete an artifact
  konfig git-source                             show the org git source
  konfig git-source set <repo> [branch]         point the org at a git repo
  konfig git-source sync                        sync the git source now
  konfig git-source rm                          remove the git source
  konfig completion bash                        print bash completion

common flags: --endpoint, --token, -o json
env: KONFIG_ENDPOINT, KONFIG_TOKEN
`)
}

// opts holds the connection settings every command shares.
type opts struct {
	endpoint string
	token    string
	output   string
}

// bindCommon registers the shared flags on a flag set, defaulting from a config
// file then the environment (a flag on the command line overrides both).
func bindCommon(fs *flag.FlagSet) *opts {

	cfg := loadConfigFile()

	o := &opts{}
	fs.StringVar(&o.endpoint, "endpoint", firstNonEmpty(os.Getenv("KONFIG_ENDPOINT"), cfg.Endpoint, "http://localhost:8080"), "controlplane endpoint")
	fs.StringVar(&o.token, "token", firstNonEmpty(os.Getenv("KONFIG_TOKEN"), cfg.Token), "auth token (JWT)")
	fs.StringVar(&o.output, "o", "", "output format: json")
	return o
}

type configFile struct {
	Endpoint string `json:"endpoint"`
	Token    string `json:"token"`
}

// loadConfigFile reads ~/.config/konfig/config.json if present; a missing or
// unreadable file yields empty defaults.
func loadConfigFile() configFile {

	dir, err := os.UserConfigDir()
	if err != nil {
		return configFile{}
	}

	data, err := os.ReadFile(filepath.Join(dir, "konfig", "config.json"))
	if err != nil {
		return configFile{}
	}

	var cfg configFile
	json.Unmarshal(data, &cfg)
	return cfg
}

// saveConfigFile writes ~/.config/konfig/config.json (0600, it holds a token).
func saveConfigFile(cfg configFile) error {

	dir, err := os.UserConfigDir()
	if err != nil {
		return err
	}

	konfigDir := filepath.Join(dir, "konfig")
	if err := os.MkdirAll(konfigDir, 0o755); err != nil {
		return err
	}

	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}

	return os.WriteFile(filepath.Join(konfigDir, "config.json"), data, 0o600)
}

// cmdLogin exchanges basic-auth credentials for a session token and saves it
// (with the endpoint) to the config file so later commands need no --token.
func cmdLogin(args []string) error {

	fs := flag.NewFlagSet("login", flag.ExitOnError)
	o := bindCommon(fs)
	user := fs.String("user", "", "basic-auth username")
	password := fs.String("password", "", "basic-auth password")
	if err := fs.Parse(args); err != nil {
		return err
	}

	if *user == "" || *password == "" {
		return fmt.Errorf("--user and --password are required")
	}

	request, err := http.NewRequest("POST", o.endpoint+"/authentication/login", nil)
	if err != nil {
		return err
	}
	request.SetBasicAuth(*user, *password)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()

	data, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("login failed (%d): %s", response.StatusCode, strings.TrimSpace(string(data)))
	}

	var body struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(data, &body); err != nil || body.Token == "" {
		return fmt.Errorf("login response missing token")
	}

	if err := saveConfigFile(configFile{Endpoint: o.endpoint, Token: body.Token}); err != nil {
		return fmt.Errorf("saving token: %w", err)
	}

	fmt.Printf("logged in to %s; token saved\n", o.endpoint)
	return nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// do performs an API request and returns the response body, turning a non-2xx
// status into an error carrying the server's message.
func (o *opts) do(method, path string, body []byte) ([]byte, error) {

	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}

	request, err := http.NewRequest(method, o.endpoint+path, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if o.token != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: o.token})
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()

	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	if response.StatusCode >= 400 {
		return nil, fmt.Errorf("%s: %s", response.Status, strings.TrimSpace(string(data)))
	}

	return data, nil
}

// printJSON re-indents and prints a JSON body, for `-o json`.
func printJSON(data []byte) {
	var out bytes.Buffer
	json.Indent(&out, data, "", "  ")
	fmt.Println(out.String())
}

func cmdAgents(args []string) error {

	fs := flag.NewFlagSet("agents", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/agents", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var agents []types.Agent
	if err := json.Unmarshal(data, &agents); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ID\tSTATUS\tOS/ARCH\tFACTS")
	for _, agent := range agents {
		fmt.Fprintf(writer, "%s\t%s\t%s/%s\t%s\n", agent.ID, agent.Status, agent.Facts["os"], agent.Facts["arch"], extraFacts(agent.Facts))
	}
	return writer.Flush()
}

// extraFacts renders the non-built-in facts as key=value, comma-separated.
func extraFacts(facts map[string]string) string {
	builtin := map[string]bool{"os": true, "arch": true, "hostname": true}
	parts := []string{}
	for key, value := range facts {
		if !builtin[key] {
			parts = append(parts, key+"="+value)
		}
	}
	return strings.Join(parts, ",")
}

func cmdState(args []string) error {

	fs := flag.NewFlagSet("state", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig state <agent>")
	}
	agentID := fs.Arg(0)

	data, err := o.do("GET", "/agents/"+agentID+"/state", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var state types.DesiredState
	if err := json.Unmarshal(data, &state); err != nil {
		return err
	}

	fmt.Printf("desired state for %s:\n", agentID)
	for _, file := range state.Files {
		fmt.Printf("  file      %s (mode %s)\n", file.Path, file.Mode)
	}
	for _, pkg := range state.Packages {
		fmt.Printf("  package   %s (%s)\n", pkg.Name, pkg.Ensure)
	}
	for _, service := range state.Services {
		fmt.Printf("  service   %s (%s)\n", service.Name, service.Ensure)
	}
	for _, beacon := range state.Beacons {
		fmt.Printf("  beacon    %s (%s)\n", beacon.Name, beacon.Type)
	}
	if state.IsEmpty() {
		fmt.Println("  (empty)")
	}
	return nil
}

func cmdRun(args []string) error {

	fs := flag.NewFlagSet("run", flag.ExitOnError)
	o := bindCommon(fs)
	var facts factList
	fs.Var(&facts, "fact", "target agents by a fact, e.g. --fact role=web (repeatable, all must match)")
	batch := fs.String("batch", "", "rolling batch size, e.g. 5 or 10%")
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig run --fact role=web <function> [args]")
	}
	function := fs.Arg(0)

	selector, err := parseFacts(facts)
	if err != nil {
		return err
	}

	request := map[string]interface{}{
		"selector": selector,
		"function": function,
		"args":     functionArgs(function, fs.Args()[1:]),
		"batch":    *batch,
	}
	body, _ := json.Marshal(request)

	data, err := o.do("POST", "/run", body)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var dispatch struct {
		Job     struct{ ID string } `json:"job"`
		Agents  []string            `json:"agents"`
		Offline int                 `json:"offline"`
	}
	if err := json.Unmarshal(data, &dispatch); err != nil {
		return err
	}

	fmt.Printf("job %s dispatched to %d agent(s)", dispatch.Job.ID, len(dispatch.Agents))
	if dispatch.Offline > 0 {
		fmt.Printf(", %d offline", dispatch.Offline)
	}
	fmt.Println()

	return o.streamJob(dispatch.Job.ID)
}

// functionArgs turns positional CLI arguments into the args map each execution
// function expects. Functions taking no arguments ignore the rest.
func functionArgs(function string, rest []string) map[string]interface{} {

	switch function {
	case "command":
		return map[string]interface{}{"command": strings.Join(rest, " ")}
	case "package", "service":
		args := map[string]interface{}{}
		if len(rest) > 0 {
			args["name"] = rest[0]
		}
		if len(rest) > 1 {
			args["ensure"] = rest[1]
		}
		return args
	case "file":
		args := map[string]interface{}{}
		if len(rest) > 0 {
			args["path"] = rest[0]
		}
		return args
	}
	return map[string]interface{}{}
}

// factList collects repeated --fact flags.
type factList []string

func (f *factList) String() string { return strings.Join(*f, ",") }
func (f *factList) Set(value string) error {
	*f = append(*f, value)
	return nil
}

// parseFacts turns --fact key=value targets into a selector; every fact must
// match (logical AND). A value with glob characters uses the matches operator,
// otherwise equals. No facts matches every agent.
func parseFacts(facts factList) (types.Selector, error) {

	selector := types.Selector{Requirements: []types.Requirement{}}

	for _, fact := range facts {
		key, value, found := strings.Cut(fact, "=")
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if !found || key == "" {
			return selector, fmt.Errorf("invalid fact %q (want key=value)", fact)
		}

		operator := types.OperatorEquals
		if strings.ContainsAny(value, "*?[") {
			operator = types.OperatorMatches
		}
		selector.Requirements = append(selector.Requirements, types.Requirement{
			Fact:     key,
			Operator: operator,
			Value:    value,
		})
	}

	return selector, nil
}

// streamJob follows a job's SSE stream, printing each agent as it returns and a
// final summary line.
func (o *opts) streamJob(jobID string) error {

	request, err := http.NewRequest("GET", o.endpoint+"/jobs/"+jobID+"/stream", nil)
	if err != nil {
		return err
	}
	if o.token != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: o.token})
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()

	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)

	event := ""
	for scanner.Scan() {
		line := scanner.Text()

		switch {
		case strings.HasPrefix(line, "event:"):
			event = strings.TrimSpace(line[len("event:"):])

		case strings.HasPrefix(line, "data:"):
			payload := strings.TrimSpace(line[len("data:"):])

			if event == "result" {
				var result agentResult
				json.Unmarshal([]byte(payload), &result)
				printAgentResult(result)
			}
			if event == "done" {
				var report jobReport
				json.Unmarshal([]byte(payload), &report)
				fmt.Printf("done: %d/%d returned\n", report.Returned, report.Total)
				return nil
			}
		}
	}
	return scanner.Err()
}

type agentResult struct {
	AgentID string `json:"agent_id"`
	Status  string `json:"status"`
	Result  string `json:"result"`
	Error   string `json:"error"`
}

type jobReport struct {
	ID       string        `json:"id"`
	Function string        `json:"function"`
	Agents   []agentResult `json:"agents"`
	Returned int           `json:"returned"`
	Total    int           `json:"total"`
	Complete bool          `json:"complete"`
}

// printAgentResult prints one agent's return, indenting a multi-line result.
func printAgentResult(result agentResult) {
	if result.Error != "" {
		fmt.Printf("  %s: FAILED %s\n", result.AgentID, result.Error)
		return
	}
	value := strings.TrimRight(result.Result, "\n")
	if strings.Contains(value, "\n") {
		fmt.Printf("  %s:\n", result.AgentID)
		for _, line := range strings.Split(value, "\n") {
			fmt.Printf("    %s\n", line)
		}
		return
	}
	fmt.Printf("  %s: %s\n", result.AgentID, value)
}

func cmdJobs(args []string) error {

	fs := flag.NewFlagSet("jobs", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() >= 1 {
		return o.showJob(fs.Arg(0))
	}

	data, err := o.do("GET", "/jobs", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var jobs []jobReport
	if err := json.Unmarshal(data, &jobs); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ID\tFUNCTION\tRETURNED\tCOMPLETE")
	for _, job := range jobs {
		fmt.Fprintf(writer, "%s\t%s\t%d/%d\t%t\n", job.ID, job.Function, job.Returned, job.Total, job.Complete)
	}
	return writer.Flush()
}

func (o *opts) showJob(jobID string) error {

	data, err := o.do("GET", "/jobs/"+jobID, nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var job jobReport
	if err := json.Unmarshal(data, &job); err != nil {
		return err
	}

	fmt.Printf("job %s (%s): %d/%d returned, complete=%t\n", job.ID, job.Function, job.Returned, job.Total, job.Complete)
	for _, result := range job.Agents {
		printAgentResult(result)
	}
	return nil
}

// cmdEvents tails the controlplane event stream, printing each event as it
// arrives until interrupted. With -o json it prints the raw event JSON per line.
func cmdEvents(args []string) error {

	fs := flag.NewFlagSet("events", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	request, err := http.NewRequest("GET", o.endpoint+"/events/stream", nil)
	if err != nil {
		return err
	}
	if o.token != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: o.token})
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		return fmt.Errorf("stream failed: %s: %s", response.Status, strings.TrimSpace(string(body)))
	}

	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)

	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(line[len("data:"):])
		if payload == "" {
			continue
		}
		if o.output == "json" {
			fmt.Println(payload)
			continue
		}
		var event eventLine
		if json.Unmarshal([]byte(payload), &event) != nil {
			continue
		}
		printEvent(event)
	}
	return scanner.Err()
}

type eventLine struct {
	Category  string                 `json:"category"`
	Name      string                 `json:"name"`
	AgentID   string                 `json:"agent_id"`
	Data      map[string]interface{} `json:"data"`
	Timestamp time.Time              `json:"timestamp"`
}

// printEvent renders one event as a single line: time, category.name, agent, and
// a status when the event carries one.
func printEvent(event eventLine) {
	fmt.Println(formatEvent(event))
}

// formatEvent builds the one-line human rendering of an event.
func formatEvent(event eventLine) string {
	line := fmt.Sprintf("%s  %-18s", event.Timestamp.Local().Format("15:04:05"), event.Category+"."+event.Name)
	if event.AgentID != "" {
		line += "  " + event.AgentID
	}
	if status, ok := event.Data["status"].(string); ok && status != "" {
		line += "  " + status
	}
	return line
}

// cmdReactors manages event→action rules: list, add, rm.
func cmdReactors(args []string) error {

	action := "list"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = args[0]
		rest = args[1:]
	}

	switch action {
	case "list":
		return cmdReactorsList(rest)
	case "add":
		return cmdReactorsAdd(rest)
	case "rm":
		return cmdReactorsRemove(rest)
	default:
		return fmt.Errorf("unknown reactors action %q (list, add, rm)", action)
	}
}

func cmdReactorsList(args []string) error {

	fs := flag.NewFlagSet("reactors list", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/reactors", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var reactors []types.Reactor
	if err := json.Unmarshal(data, &reactors); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "NAME\tON\tACTION\tTARGET")
	for _, reactor := range reactors {
		fmt.Fprintf(writer, "%s\t%s\t%s\t%s\n", reactor.Name, reactorPattern(reactor), reactor.Action, reactorTarget(reactor))
	}
	return writer.Flush()
}

// reactorPattern renders a reactor's match as category.event, with * for a
// wildcard field.
func reactorPattern(reactor types.Reactor) string {
	category := reactor.Category
	if category == "" {
		category = "*"
	}
	event := reactor.Event
	if event == "" {
		event = "*"
	}
	return category + "." + event
}

func reactorTarget(reactor types.Reactor) string {
	switch reactor.Action {
	case types.ReactorActionRun:
		return reactor.Function
	case types.ReactorActionWebhook:
		return reactor.WebhookURL
	}
	return ""
}

func cmdReactorsAdd(args []string) error {

	fs := flag.NewFlagSet("reactors add", flag.ExitOnError)
	o := bindCommon(fs)
	on := fs.String("on", "", "event pattern to match: category.event (either side may be * or omitted for any)")
	actionKind := fs.String("action", "", "action: converge | run | webhook")
	function := fs.String("function", "", "function to run (for --action run)")
	webhook := fs.String("webhook", "", "webhook URL (for --action webhook)")
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig reactors add <name> --on <category.event> --action <converge|run|webhook> [--function <fn>] [--webhook <url>]")
	}

	category, event := parseReactorPattern(*on)
	body := types.Reactor{
		Name:       fs.Arg(0),
		Category:   category,
		Event:      event,
		Action:     *actionKind,
		Function:   *function,
		WebhookURL: *webhook,
	}
	payload, _ := json.Marshal(body)

	data, err := o.do("POST", "/reactors", payload)
	if err != nil {
		return err
	}
	printJSON(data)
	return nil
}

// parseReactorPattern splits a "category.event" pattern; a "*" or empty side is
// a wildcard (empty string on the wire).
func parseReactorPattern(pattern string) (string, string) {
	if pattern == "" || pattern == "*" {
		return "", ""
	}
	category, event, found := strings.Cut(pattern, ".")
	if !found {
		category, event = pattern, ""
	}
	if category == "*" {
		category = ""
	}
	if event == "*" {
		event = ""
	}
	return category, event
}

func cmdReactorsRemove(args []string) error {

	fs := flag.NewFlagSet("reactors rm", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig reactors rm <name|id>")
	}
	target := fs.Arg(0)

	// Reactors are unique by name within an org, so accept a name and resolve it
	// to an id; a value that is already an id passes straight through.
	if data, err := o.do("GET", "/reactors", nil); err == nil {
		var reactors []types.Reactor
		if json.Unmarshal(data, &reactors) == nil {
			for _, reactor := range reactors {
				if reactor.Name == target {
					target = reactor.Id.String()
					break
				}
			}
		}
	}

	_, err := o.do("DELETE", "/reactors/"+target, nil)
	return err
}

// cmdOrchestrations manages multi-agent workflows: list, add, run, rm, runs.
func cmdOrchestrations(args []string) error {

	action := "list"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = args[0]
		rest = args[1:]
	}

	switch action {
	case "list":
		return cmdOrchestrationsList(rest)
	case "add":
		return cmdOrchestrationsAdd(rest)
	case "run":
		return cmdOrchestrationsRun(rest)
	case "rm":
		return cmdOrchestrationsRemove(rest)
	case "runs":
		return cmdOrchestrationRuns(rest)
	default:
		return fmt.Errorf("unknown orchestrations action %q (list, add, run, rm, runs)", action)
	}
}

func cmdOrchestrationsList(args []string) error {

	fs := flag.NewFlagSet("orchestrations list", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/orchestrations", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var orchestrations []types.Orchestration
	if err := json.Unmarshal(data, &orchestrations); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "NAME\tSTEPS")
	for _, orchestration := range orchestrations {
		fmt.Fprintf(writer, "%s\t%d\n", orchestration.Name, len(orchestration.Steps))
	}
	return writer.Flush()
}

func cmdOrchestrationsAdd(args []string) error {

	fs := flag.NewFlagSet("orchestrations add", flag.ExitOnError)
	o := bindCommon(fs)
	file := fs.String("f", "", "path to a JSON orchestration document ({\"name\":..., \"steps\":[...]})")
	fs.Parse(args)

	if *file == "" {
		return fmt.Errorf("usage: konfig orchestrations add -f <file.json>")
	}

	body, err := os.ReadFile(*file)
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/orchestrations", body)
	if err != nil {
		return err
	}
	printJSON(data)
	return nil
}

func cmdOrchestrationsRemove(args []string) error {

	fs := flag.NewFlagSet("orchestrations rm", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig orchestrations rm <name|id>")
	}

	id, err := o.orchestrationID(fs.Arg(0))
	if err != nil {
		return err
	}
	_, err = o.do("DELETE", "/orchestrations/"+id, nil)
	return err
}

// cmdOrchestrationsRun triggers a run and follows it: it polls the run and prints
// each step's outcome as it resolves, until the run finishes.
func cmdOrchestrationsRun(args []string) error {

	fs := flag.NewFlagSet("orchestrations run", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig orchestrations run <name|id>")
	}

	id, err := o.orchestrationID(fs.Arg(0))
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/orchestrations/"+id+"/run", []byte("{}"))
	if err != nil {
		return err
	}
	var run types.OrchestrationRun
	if err := json.Unmarshal(data, &run); err != nil {
		return err
	}
	fmt.Printf("run %s started\n", run.Id)

	printed := map[string]types.StepStatus{}
	for {
		data, err := o.do("GET", "/orchestration-runs/"+run.Id.String(), nil)
		if err != nil {
			return err
		}
		if err := json.Unmarshal(data, &run); err != nil {
			return err
		}

		for _, step := range run.Steps {
			if printed[step.Name] == step.Status {
				continue
			}
			// Only announce terminal or running transitions, not the initial pending.
			if step.Status != types.StepStatusPending {
				fmt.Printf("  %-20s %s", step.Name, step.Status)
				if step.Total > 0 || step.Status == types.StepStatusSucceeded || step.Status == types.StepStatusFailed {
					fmt.Printf(" (%d/%d)", step.Returned, step.Total)
				}
				fmt.Println()
			}
			printed[step.Name] = step.Status
		}

		if run.Status != types.OrchestrationRunRunning {
			fmt.Printf("run %s\n", run.Status)
			if run.Status == types.OrchestrationRunFailed {
				os.Exit(1)
			}
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func cmdOrchestrationRuns(args []string) error {

	fs := flag.NewFlagSet("orchestrations runs", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() >= 1 {
		data, err := o.do("GET", "/orchestration-runs/"+fs.Arg(0), nil)
		if err != nil {
			return err
		}
		printJSON(data)
		return nil
	}

	data, err := o.do("GET", "/orchestration-runs", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var runs []types.OrchestrationRun
	if err := json.Unmarshal(data, &runs); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ID\tORCHESTRATION\tSTATUS")
	for _, run := range runs {
		fmt.Fprintf(writer, "%s\t%s\t%s\n", run.Id, run.Name, run.Status)
	}
	return writer.Flush()
}

// orchestrationID resolves an orchestration name (unique within an org) to its
// id; a value that is already an id passes straight through.
func (o *opts) orchestrationID(target string) (string, error) {
	data, err := o.do("GET", "/orchestrations", nil)
	if err != nil {
		return "", err
	}
	var orchestrations []types.Orchestration
	if json.Unmarshal(data, &orchestrations) == nil {
		for _, orchestration := range orchestrations {
			if orchestration.Name == target {
				return orchestration.Id.String(), nil
			}
		}
	}
	return target, nil
}

// cmdSchedules manages cron-triggered runs: list, add, rm.
func cmdSchedules(args []string) error {

	action := "list"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = args[0]
		rest = args[1:]
	}

	switch action {
	case "list":
		return cmdSchedulesList(rest)
	case "add":
		return cmdSchedulesAdd(rest)
	case "rm":
		return cmdSchedulesRemove(rest)
	default:
		return fmt.Errorf("unknown schedules action %q (list, add, rm)", action)
	}
}

func cmdSchedulesList(args []string) error {

	fs := flag.NewFlagSet("schedules list", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/schedules", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var schedules []types.Schedule
	if err := json.Unmarshal(data, &schedules); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "NAME\tCRON\tKIND\tLAST RUN")
	for _, schedule := range schedules {
		lastRun := "never"
		if schedule.LastRunAt != nil {
			lastRun = schedule.LastRunAt.Local().Format("2006-01-02 15:04")
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\t%s\n", schedule.Name, schedule.Cron, schedule.Kind, lastRun)
	}
	return writer.Flush()
}

func cmdSchedulesAdd(args []string) error {

	fs := flag.NewFlagSet("schedules add", flag.ExitOnError)
	o := bindCommon(fs)
	file := fs.String("f", "", "path to a JSON schedule document ({\"name\":..., \"cron\":..., \"kind\":..., \"target\":{...}})")
	fs.Parse(args)

	if *file == "" {
		return fmt.Errorf("usage: konfig schedules add -f <file.json>")
	}

	body, err := os.ReadFile(*file)
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/schedules", body)
	if err != nil {
		return err
	}
	printJSON(data)
	return nil
}

func cmdSchedulesRemove(args []string) error {

	fs := flag.NewFlagSet("schedules rm", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return fmt.Errorf("usage: konfig schedules rm <name|id>")
	}
	target := fs.Arg(0)

	if data, err := o.do("GET", "/schedules", nil); err == nil {
		var schedules []types.Schedule
		if json.Unmarshal(data, &schedules) == nil {
			for _, schedule := range schedules {
				if schedule.Name == target {
					target = schedule.Id.String()
					break
				}
			}
		}
	}

	_, err := o.do("DELETE", "/schedules/"+target, nil)
	return err
}

func cmdApply(args []string) error {

	fs := flag.NewFlagSet("apply", flag.ExitOnError)
	o := bindCommon(fs)
	file := fs.String("f", "", "config document to apply")
	agent := fs.String("agent", "", "target agent id")
	profile := fs.String("profile", "", "target profile name (converge now)")
	fs.Parse(args)

	if *profile != "" {
		return o.convergeProfile(*profile)
	}

	if *file == "" || *agent == "" {
		return fmt.Errorf("usage: konfig apply -f <file> --agent <id>  (or --profile <name>)")
	}

	document, err := os.ReadFile(*file)
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/agents/"+*agent+"/apply", document)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}
	fmt.Printf("applied %s to %s\n", *file, *agent)
	return nil
}

// convergeProfile resolves a profile by name and reconverges its agents now.
func (o *opts) convergeProfile(name string) error {

	id, err := o.profileID(name)
	if err != nil {
		return err
	}

	data, err := o.do("POST", "/profiles/"+id+"/converge", []byte("{}"))
	if err != nil {
		return err
	}
	fmt.Printf("converged profile %q: %s\n", name, strings.TrimSpace(string(data)))
	return nil
}

// profileID looks up a profile's id by name.
func (o *opts) profileID(name string) (string, error) {

	data, err := o.do("GET", "/profiles", nil)
	if err != nil {
		return "", err
	}

	var profiles []types.Profile
	if err := json.Unmarshal(data, &profiles); err != nil {
		return "", err
	}

	for _, profile := range profiles {
		if profile.Name == name {
			return profile.Id.String(), nil
		}
	}
	return "", fmt.Errorf("no profile named %q", name)
}

func cmdTest(args []string) error {

	fs := flag.NewFlagSet("test", flag.ExitOnError)
	o := bindCommon(fs)
	agent := fs.String("agent", "", "target agent id")
	profile := fs.String("profile", "", "target profile name")
	fs.Parse(args)

	switch {
	case *agent != "":
		data, err := o.do("POST", "/agents/"+*agent+"/test", nil)
		if err != nil {
			return err
		}
		var task types.Task
		if err := json.Unmarshal(data, &task); err != nil {
			return err
		}
		return o.pollTask(*agent, task.ID)

	case *profile != "":
		id, err := o.profileID(*profile)
		if err != nil {
			return err
		}
		data, err := o.do("POST", "/profiles/"+id+"/test", []byte("{}"))
		if err != nil {
			return err
		}
		var previews map[string]string
		if err := json.Unmarshal(data, &previews); err != nil {
			return err
		}
		for agentID, taskID := range previews {
			o.pollTask(agentID, taskID)
		}
		return nil

	default:
		return fmt.Errorf("usage: konfig test --agent <id> | --profile <name>")
	}
}

// pollTask waits for a task to reach a terminal state and prints its report:
// the agent's per-resource "would change" lines for a dry run.
func (o *opts) pollTask(agentID, taskID string) error {

	deadline := time.Now().Add(30 * time.Second)
	for {
		data, err := o.do("GET", "/tasks/"+taskID, nil)
		if err != nil {
			return err
		}

		var task types.Task
		if err := json.Unmarshal(data, &task); err != nil {
			return err
		}

		if task.Status == types.TaskStatusCompleted || task.Status == types.TaskStatusFailed {
			report := task.Result
			if task.Error != "" {
				report = task.Error
			}
			fmt.Printf("%s:\n", agentID)
			for _, line := range strings.Split(strings.TrimRight(report, "\n"), "\n") {
				fmt.Printf("  %s\n", line)
			}
			return nil
		}

		if time.Now().After(deadline) {
			return fmt.Errorf("%s: timed out waiting for dry-run report", agentID)
		}
		time.Sleep(300 * time.Millisecond)
	}
}

func cmdFiles(args []string) error {

	fs := flag.NewFlagSet("files", flag.ExitOnError)
	path := fs.String("f", "", "file to upload (put); stdin if omitted")
	o := bindCommon(fs)
	fs.Parse(args)

	action := "list"
	if fs.NArg() > 0 {
		action = fs.Arg(0)
	}

	switch action {
	case "list":
		data, err := o.do("GET", "/files", nil)
		if err != nil {
			return err
		}
		if o.output == "json" {
			printJSON(data)
			return nil
		}
		var files []types.Artifact
		if err := json.Unmarshal(data, &files); err != nil {
			return err
		}
		writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(writer, "NAME\tSIZE\tHASH")
		for _, file := range files {
			fmt.Fprintf(writer, "%s\t%d\t%s\n", file.Name, file.Size, short(file.Hash))
		}
		return writer.Flush()

	case "put":
		if fs.NArg() < 2 {
			return fmt.Errorf("usage: konfig files put <name> [-f <path>]")
		}
		name := fs.Arg(1)
		var content []byte
		var err error
		if *path != "" {
			content, err = os.ReadFile(*path)
		} else {
			content, err = io.ReadAll(os.Stdin)
		}
		if err != nil {
			return err
		}
		data, err := o.do("PUT", "/files/"+name, content)
		if err != nil {
			return err
		}
		printJSON(data)
		return nil

	case "get":
		if fs.NArg() < 2 {
			return fmt.Errorf("usage: konfig files get <name>")
		}
		data, err := o.do("GET", "/files/"+fs.Arg(1), nil)
		if err != nil {
			return err
		}
		os.Stdout.Write(data)
		return nil

	case "rm":
		if fs.NArg() < 2 {
			return fmt.Errorf("usage: konfig files rm <name>")
		}
		_, err := o.do("DELETE", "/files/"+fs.Arg(1), nil)
		return err

	default:
		return fmt.Errorf("unknown files action %q (list, put, get, rm)", action)
	}
}

func cmdGitSource(args []string) error {

	fs := flag.NewFlagSet("git-source", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	action := "show"
	if fs.NArg() > 0 {
		action = fs.Arg(0)
	}

	switch action {
	case "show":
		data, err := o.do("GET", "/git-source", nil)
		if err != nil {
			return err
		}
		printJSON(data)
		return nil

	case "set":
		if fs.NArg() < 2 {
			return fmt.Errorf("usage: konfig git-source set <repo> [branch]")
		}
		body := map[string]string{"repo": fs.Arg(1)}
		if fs.NArg() > 2 {
			body["branch"] = fs.Arg(2)
		}
		payload, _ := json.Marshal(body)
		_, err := o.do("PUT", "/git-source", payload)
		return err

	case "sync":
		data, err := o.do("POST", "/git-source/sync", []byte("{}"))
		if err != nil {
			return err
		}
		printJSON(data)
		return nil

	case "rm":
		_, err := o.do("DELETE", "/git-source", nil)
		return err

	default:
		return fmt.Errorf("unknown git-source action %q (show, set, sync, rm)", action)
	}
}

// short truncates a hash for display.
func short(hash string) string {
	if len(hash) > 12 {
		return hash[:12]
	}
	return hash
}

func cmdCompletion(args []string) error {
	if len(args) < 1 || args[0] != "bash" {
		return fmt.Errorf("usage: konfig completion bash")
	}
	fmt.Print(bashCompletion)
	return nil
}

const bashCompletion = `# konfig bash completion: source this or add to ~/.bashrc:
#   source <(konfig completion bash)
_konfig() {
  local commands="agents state run jobs events reactors orchestrations schedules apply test files git-source completion help"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "$commands" -- "${COMP_WORDS[1]}") )
  fi
}
complete -F _konfig konfig
`
