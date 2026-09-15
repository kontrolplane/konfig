// Command konfig is the CLI for the konfig controlplane: targeted execution,
// state apply, and inspection over the controlplane HTTP API.
package cli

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
	"sort"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Run is the konfig CLI's entry point, returning the process exit code. Taking
// argv as a parameter rather than reading os.Args is what lets a test drive a
// whole command the way a user does.
func Run(argv []string) int {
	if len(argv) < 1 {
		usage()
		return 2
	}

	command := argv[0]
	args := argv[1:]

	var err error
	switch command {
	case "login":
		err = cmdLogin(args)
	case "agents":
		err = cmdAgents(args)
	case "agent":
		err = cmdAgent(args)
	case "tasks":
		err = cmdTasks(args)
	case "profiles":
		err = cmdProfiles(args)
	case "values":
		err = cmdValues(args)
	case "modules":
		err = cmdModules(args)
	case "agent-profiles":
		err = cmdAgentProfiles(args)
	case "agent-token":
		err = cmdAgentToken(args)
	case "enrolments":
		err = cmdEnrolments(args)
	case "state":
		err = cmdState(args)
	case "run":
		err = cmdRun(args)
	case "jobs":
		err = cmdJobs(args)
	case "audit":
		err = cmdAudit(args)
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
	case "plan":
		err = cmdPlan(args)
	case "files":
		err = cmdFiles(args)
	case "git-source":
		err = cmdGitSource(args)
	case "ssh-hosts":
		err = cmdSSHHosts(args)
	case "inventory":
		err = cmdInventory(args)
	case "vulnerabilities":
		err = cmdVulnerabilities(args)
	case "seal":
		err = cmdSeal(args)
	case "validate":
		err = cmdValidate(args)
	case "fmt":
		err = cmdFmt(args)
	case "version", "--version":
		err = cmdVersion(args)
	case "completion":
		err = cmdCompletion(args)
	case "-h", "--help", "help":
		usage()
		return 0
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", command)
		usage()
		return 2
	}

	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return exitCodeFor(err)
	}

	return 0
}

func usage() {
	fmt.Fprint(os.Stderr, `konfig: controlplane CLI

usage:
  konfig login --user <u> --password <p>        get a token via basic auth, save it
  konfig agents                                 list agents
  konfig agent <id>                             show one agent: status, facts, last seen
  konfig tasks <agent>                          an agent's task history (what ran here)
  konfig state <agent>                          show an agent's desired state
  konfig agent-profiles <agent>                 the profiles currently matching an agent
  konfig profiles | values | modules            list config objects (declared in the config repo)
  konfig agent-token                            the org's agent enrolment token
  konfig enrolments [pending|approve|revoke]    agent identities: enrolled, waiting, revoked
  konfig run --fact role=web <function> [args]  targeted execution
  konfig run --fact role=web --targets          preview the matched agents, dispatch nothing
  konfig jobs [id]                              list jobs, or show one
  konfig jobs cancel <id>                       stop a rolling run before its next wave
  konfig jobs rerun <id>                        re-dispatch a job to the agents that failed it
  konfig audit [--action|--actor|--since]       the audit trail: who did what, newest first
  konfig events                                 tail fleet events (Ctrl-C to stop)
  konfig reactors                               list event→action rules (declared in the config repo)
  konfig orchestrations                         list orchestrations (declared in the config repo)
  konfig orchestrations run <name>              run one and follow its steps
  konfig orchestrations runs [id]               list runs, or show one
  konfig schedules                              list cron schedules (declared in the config repo)
  konfig apply -f <file> --agent <id>           push a config document
  konfig apply --profile <name>                 converge a profile now
  konfig test --agent <id> | --profile <name>   dry-run (what would change)
  konfig plan --ref <branch|tag|sha>            what a git ref would change fleet-wide, before it merges
  konfig files                                  list file-store artifacts
  konfig files put <name> [-f <path>]           upload an artifact (stdin if no -f)
  konfig files get <name>                       print an artifact's content
  konfig files rm <name>                        delete an artifact
  konfig git-source                             show the org git source
  konfig git-source set <repo> [branch]         point the org at a git repo
  konfig git-source sync                        sync the git source now
  konfig git-source rm                          remove the git source
  konfig ssh-hosts                              list the SSH inventory (declared in the config repo)
  konfig inventory <agent>                      the packages an agent reported installed
  konfig vulnerabilities [--id CVE-...]         advisories matching the fleet's inventory
  konfig seal [--value <secret>]                seal a secret to an ENC[...] value (stdin if no --value)
  konfig validate [-d <dir>]                    validate a config repo locally (no controlplane)
  konfig fmt [-d <dir>] [-check] [-diff]        format the config repo's HCL (no controlplane)
  konfig version [-o json]                      print version, commit, and build date
  konfig completion bash                        print bash completion

functions (for konfig run):
  ping | command <cmd> | package <name> [absent] | service <name> [stopped] | file <path> |
  converge | reboot [required] | query <disk|memory|load|uptime|interfaces|packages> [path]

targeting (--fact is repeatable and ANDs; --agent narrows it further):
  --fact role=web           equals, or a glob match when the value contains * ? [
  --fact env!=prod          not equals
  --fact 'env in a,b'       one of
  --fact datacenter         the fact is set, whatever its value
  --agent web-01            this agent by id

common flags: --endpoint, --token, -o json
env: KONFIG_ENDPOINT, KONFIG_TOKEN
`)
}

// opts holds the connection settings every command shares.
type opts struct {
	endpoint string
	token    string
	output   string
	resolved bool
}

// commonFlags are the flags bindCommon registers. Named so the run parser can
// tell "a konfig flag in the wrong position" from "an argument to the command
// being run": `--fact` after the function is always a mistake, `-la` is not.
var commonFlags = []string{"endpoint", "token", "o"}

// bindCommon registers the shared flags on a flag set.
//
// Deliberately with empty defaults. `flag.PrintDefaults` prints DefValue
// verbatim, so resolving the token here meant `konfig run -h` printed the
// caller's session JWT - into the terminal, into CI logs, and into every bug
// report where someone pastes help output. Precedence is applied in resolve()
// after Parse instead, where nothing prints it.
func bindCommon(fs *flag.FlagSet) *opts {

	o := &opts{}
	fs.StringVar(&o.endpoint, "endpoint", "", "controlplane endpoint (default: $KONFIG_ENDPOINT, the config file, then http://localhost:8080)")
	fs.StringVar(&o.token, "token", "", "auth token JWT (default: $KONFIG_TOKEN or the config file)")
	fs.StringVar(&o.output, "o", "", "output format: json")
	return o
}

// resolve fills in whatever the command line did not set, from the environment
// then the config file. Idempotent, and called from every path that reads the
// endpoint or token so that no subcommand can forget it.
func (o *opts) resolve() {

	if o.resolved {
		return
	}
	o.resolved = true

	cfg := loadConfigFile()
	o.endpoint = firstNonEmpty(o.endpoint, os.Getenv("KONFIG_ENDPOINT"), cfg.Endpoint, "http://localhost:8080")
	o.token = firstNonEmpty(o.token, os.Getenv("KONFIG_TOKEN"), cfg.Token)

	// KONFIG_OUTPUT so a pipeline can set the format once, the way it already
	// sets the endpoint and the token, instead of retyping -o on every line.
	o.output = firstNonEmpty(o.output, os.Getenv("KONFIG_OUTPUT"))
}

// validateOutput refuses a format konfig does not have.
//
// Every site tests `o.output == "json"` and falls through to the human
// rendering otherwise, with nothing checking the value - so `-o yaml`, `-o
// JSON` and a typo'd `-o jsonl` printed tab-aligned prose and exited 0. That is
// the failure the exit codes exist to prevent: the output says one thing and
// the status says another, and the jq downstream is what finds out.
func (o *opts) validateOutput() error {

	switch o.output {
	case "", "json":
		return nil
	}
	return usageErrorf("unknown output format %q (json, or omit for the human rendering)", o.output)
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
		return usageErrorf("--user and --password are required")
	}

	o.resolve()

	request, err := http.NewRequest("POST", o.endpoint+"/authentication/login", nil)
	if err != nil {
		return err
	}
	request.SetBasicAuth(*user, *password)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return unreachable(err, o.endpoint)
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

	o.resolve()

	// Here rather than per command, so every controlplane command inherits it
	// and none can forget - the same reason resolve() is called from here.
	if err := o.validateOutput(); err != nil {
		return nil, err
	}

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
		return nil, unreachable(err, o.endpoint)
	}
	defer response.Body.Close()

	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusUnauthorized {
		return nil, unauthorized(response.Status, strings.TrimSpace(string(data)))
	}
	if response.StatusCode >= 400 {
		return nil, failedErrorf("%s: %s", response.Status, strings.TrimSpace(string(data)))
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
		fmt.Fprintf(writer, "%s\t%s\t%s/%s\t%s\n", agent.Id, agent.Status, agent.Facts["os"], agent.Facts["arch"], extraFacts(agent.Facts))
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
		return usageErrorf("usage: konfig state <agent>")
	}
	agentId := fs.Arg(0)

	data, err := o.do("GET", "/agents/"+agentId+"/state", nil)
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

	fmt.Printf("desired state for %s:\n", agentId)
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

// misplacedFlag reports the first argument that names a konfig flag, which after
// the function is always a mistake rather than an argument to it. Returns "" when
// nothing in args is one of ours.
//
// --fact=role=web as well as --fact role=web.
func misplacedFlag(args []string) string {

	known := append([]string{"fact", "batch"}, commonFlags...)

	for _, arg := range args {
		if !strings.HasPrefix(arg, "-") {
			continue
		}
		name := strings.TrimLeft(arg, "-")
		if index := strings.Index(name, "="); index >= 0 {
			name = name[:index]
		}
		for _, candidate := range known {
			if name == candidate {
				return "--" + candidate
			}
		}
	}

	return ""
}

// cmdRun fans a function out across the fleet.
//
// --targets answers "who would this hit", which is the question worth asking
// before a fleet-wide command rather than after, so it needs no function.
//
// Flag placement is checked rather than trusted. Go's flag package stops
// parsing at the first non-flag token, so a targeting flag written after the
// function was silently dropped - and an empty selector matches every agent,
// which turned `konfig run command ... --fact role=web` into a fleet-wide root
// shell. A misplaced konfig flag is rejected rather than guessed at, and only
// konfig's own flag names are rejected, so `konfig run command ls -la` still
// passes -la through as an argument. An empty selector really is every agent in
// the organisation, which is a legitimate thing to want but should never be a
// surprise, so it says so on stderr rather than letting a forgotten flag look
// like a narrow run; --agent is targeting too, so it silences the warning.
//
// A query's answer is the distribution across the fleet rather than a sequence
// of arrivals, so its results are held and grouped rather than streamed one
// line per host.
func cmdRun(args []string) error {

	fs := flag.NewFlagSet("run", flag.ExitOnError)
	o := bindCommon(fs)
	var facts factList
	var agentIds factList
	fs.Var(&facts, "fact", "target by a fact: role=web, role!=web, 'env in a,b', or a bare key (repeatable, all must match)")
	fs.Var(&agentIds, "agent", "target one agent by id (repeatable); combines with --fact")
	batch := fs.String("batch", "", "rolling batch size, e.g. 5 or 10%")
	targets := fs.Bool("targets", false, "print the agents this would reach and exit, dispatching nothing")
	yes := fs.Bool("yes", false, "proceed with a fleet-wide run: no --fact and no --agent means every agent in the organisation")
	describe(fs, synopsis{
		use:     "run [--fact k=v] [--agent id] <function> [args]",
		summary: "run a function on every agent the targeting matches, streaming results as they return.",
		examples: []string{
			"konfig run --fact role=web command 'systemctl reload traefik'",
			"konfig run --fact role=web --fact env=prod package traefik",
			"konfig run --fact 'env in prod,staging' --batch 25% converge",
			"konfig run --fact role=web --targets            # who would this hit?",
			"konfig run --fact role=db query disk /var       # ask, do not change",
		},
		notes: []string{`targeting:
  --fact is repeatable and every one must match (AND, never OR).
  a value containing * ? [ switches the operator from equals to matches.
  --fact env!=prod excludes; --fact 'env in a,b' is one of; a bare --fact key
  matches any agent that reports the fact at all.
  --agent narrows the match further; it never widens it.
  with no targeting at all, every agent in the organisation is a target.

functions: ping | command <cmd> | package <name> [absent] |
           service <name> [stopped] | file <path> | converge |
           reboot [required] | query <disk|memory|load|uptime|interfaces|packages> [path]

reboot takes the host down and reports that it will, rather than failing the
way 'command reboot' does when the connection drops mid-command. 'reboot
required' restarts only a host that says it needs to, asked of the host at
that moment rather than read off the cached reboot_required fact.

query is the only read-only function: it answers a question about a host
rather than changing it, and its results are grouped rather than listed
per agent.`},
	})
	fs.Parse(args)

	if *targets {
		return o.printTargets(facts, agentIds)
	}

	if fs.NArg() < 1 {
		return usageErrorf("usage: konfig run --fact role=web <function> [args]")
	}
	function := fs.Arg(0)

	if misplaced := misplacedFlag(fs.Args()[1:]); misplaced != "" {
		return usageErrorf("%s must come before the function: konfig run %s ... %s [args]",
			misplaced, misplaced, function)
	}

	selector, err := parseFacts(facts)
	if err != nil {
		return err
	}

	// Between a typo and the whole fleet there used to be one line on stderr
	// that nothing blocked on.
	//
	// `konfig run` reaches every host as root, and --targets is a preview in a
	// *separate invocation* - you type the command to look, then retype it to
	// fire, which is exactly the edit where the typo lives. A dropped --fact is
	// silent: the selector is empty, an empty selector matches everything, and
	// the warning scrolls past above the output. Failing closed costs one flag
	// in the legitimate case, which is the fleet-wide run somebody meant.
	if len(selector.Requirements) == 0 && len(agentIds) == 0 && !*yes {
		return usageErrorf("no --fact and no --agent: this would reach every agent in the organisation.\n" +
			"  see who first:  konfig run --targets ...\n" +
			"  or say so:      konfig run --yes ...")
	}

	request := map[string]interface{}{
		"selector": selector,
		"agents":   []string(agentIds),
		"function": function,
		"args":     functionArgs(function, fs.Args()[1:]),
		"batch":    *batch,
	}
	body, _ := json.Marshal(request)

	data, err := o.do("POST", "/run", body)
	if err != nil {
		return err
	}
	var dispatch struct {
		Job     struct{ Id string } `json:"job"`
		Agents  []string            `json:"agents"`
		Offline int                 `json:"offline"`
	}
	if err := json.Unmarshal(data, &dispatch); err != nil {
		return err
	}

	// -o json used to return here, with the dispatch envelope and exit 0.
	//
	// That envelope carries the job id, the agents the job was *sent to*, and an
	// offline count - and nothing a script could branch on to learn the run
	// failed. So `konfig run -o json ... | jq` reported success for a run in
	// which every agent failed, because the code that collects results and sets
	// the exit status is in the stream below, which was never reached. A
	// scripting mode that cannot see a failure is worse than no scripting mode.
	//
	// The line about dispatch is narration, so it goes only to a human; the
	// stream now emits the terminal report as the document, which is the object
	// worth having anyway.
	if o.output != "json" {
		fmt.Printf("job %s dispatched to %d agent(s)", dispatch.Job.Id, len(dispatch.Agents))
		if dispatch.Offline > 0 {
			fmt.Printf(", %d offline", dispatch.Offline)
		}
		fmt.Println()
	}

	return o.streamJobGrouped(dispatch.Job.Id, function == "query")
}

// functionArgs turns positional CLI arguments into the args map each execution
// function expects. Functions taking no arguments ignore the rest.
//
// `query disk /var`: the second word is what to look at, for the kinds that
// take a subject. `reboot required` restarts only a host that says it needs
// one. Spelled as a bare word rather than a flag, matching `package nginx
// absent` and `service nginx stopped`.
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
	case "query":
		args := map[string]interface{}{}
		if len(rest) > 0 {
			args["query"] = rest[0]
		}
		if len(rest) > 1 {
			args["path"] = rest[1]
		}
		return args
	case "reboot":
		return map[string]interface{}{"required": len(rest) > 0 && rest[0] == "required"}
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
// parseFacts turns --fact arguments into a selector.
//
// The selector language has five operators and --fact could reach two of them,
// so "everything except prod" - a routine compound match in salt - was
// declarable in konfig.hcl and impossible ad hoc. The four forms below cover all
// five:
//
//	role=web            equals, or matches when the value globs
//	role!=web           not_equals
//	env in prod,staging in
//	datacenter          exists
//
// Order matters: != is checked before =, or `role!=web` parses as the fact
// `role!` equal to `web`, which matches nothing and says nothing about why.
func parseFacts(facts factList) (types.Selector, error) {

	selector := types.Selector{Requirements: []types.Requirement{}}

	for _, fact := range facts {
		requirement, err := parseFact(fact)
		if err != nil {
			return selector, err
		}
		selector.Requirements = append(selector.Requirements, requirement)
	}

	return selector, nil
}

// parseFact reads one --fact expression into a requirement. A glob switches to
// matches, so `--fact host=web-*` targets a prefix. `env in prod,staging` is
// the one form that needs a word, since a punctuation spelling of a set is
// worse to read than the word is to type. A bare name is an existence test, and
// anything with a space in it is refused: that is a mistyped operator, and
// reading it as a fact name would silently match nothing.
func parseFact(fact string) (types.Requirement, error) {

	trimmed := strings.TrimSpace(fact)

	if key, value, found := strings.Cut(trimmed, "!="); found {
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if key == "" {
			return types.Requirement{}, usageErrorf("invalid fact %q (want key!=value)", fact)
		}
		return types.Requirement{Fact: key, Operator: types.OperatorNotEquals, Value: value}, nil
	}

	if key, value, found := strings.Cut(trimmed, "="); found {
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if key == "" {
			return types.Requirement{}, usageErrorf("invalid fact %q (want key=value)", fact)
		}
		operator := types.OperatorEquals
		if strings.ContainsAny(value, "*?[") {
			operator = types.OperatorMatches
		}
		return types.Requirement{Fact: key, Operator: operator, Value: value}, nil
	}

	if key, list, found := strings.Cut(trimmed, " in "); found {
		key = strings.TrimSpace(key)
		values := []string{}
		for _, value := range strings.Split(list, ",") {
			if value = strings.TrimSpace(value); value != "" {
				values = append(values, value)
			}
		}
		if key == "" || len(values) == 0 {
			return types.Requirement{}, usageErrorf("invalid fact %q (want 'key in a,b,c')", fact)
		}
		return types.Requirement{Fact: key, Operator: types.OperatorIn, Values: values}, nil
	}

	if trimmed == "" || strings.ContainsAny(trimmed, " \t") {
		return types.Requirement{}, usageErrorf("invalid fact %q (want key=value, key!=value, 'key in a,b,c', or a bare key)", fact)
	}
	return types.Requirement{Fact: trimmed, Operator: types.OperatorExists}, nil
}

// streamJob follows a job's SSE stream, printing each agent as it returns and a
// final summary line.
func (o *opts) streamJob(jobId string) error {
	return o.streamJobGrouped(jobId, false)
}

// streamJobGrouped follows a job, printing each agent as it returns - or, for a
// query, holding the results and printing the distribution at the end, since a
// query's answer is the shape of the fleet rather than a sequence of arrivals.
//
// "3/5 returned" and exit 0 was the worst of the untrustworthy statuses: a
// fan-out where every agent failed looked like a success to anything
// reading $?. A run succeeds when every targeted agent returned and none of
// them failed.
func (o *opts) streamJobGrouped(jobId string, grouped bool) error {

	o.resolve()

	request, err := http.NewRequest("GET", o.endpoint+"/jobs/"+jobId+"/stream", nil)
	if err != nil {
		return err
	}
	if o.token != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: o.token})
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		// unreachable, not a bare error: these three sites build their own
		// request rather than going through do(), so a refused connection was
		// exiting 1 like an ordinary failure instead of 3, and losing the
		// port hint that tells a new user they typed the console's port.
		return unreachable(err, o.endpoint)
	}
	defer response.Body.Close()

	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)

	event := ""
	collected := []agentResult{}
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
				switch {
				case o.output == "json":
					// Held back: the terminal report carries every agent, so
					// emitting each result too would put two documents on
					// stdout and break the `| jq` this mode exists for.
				case grouped:
					collected = append(collected, result)
				default:
					printAgentResult(result)
				}
			}
			if event == "done" {
				var report jobReport
				json.Unmarshal([]byte(payload), &report)

				if o.output == "json" {
					printJSON([]byte(payload))
				} else {
					if grouped {
						groupQueryResults(collected)
					}
					fmt.Printf("done: %d/%d returned\n", report.Returned, report.Total)
				}

				failed := 0
				for _, agent := range report.Agents {
					if agent.Status == string(types.TaskStatusFailed) || agent.Error != "" {
						failed++
					}
				}
				switch {
				case failed > 0:
					return failedErrorf("%d of %d agent(s) failed", failed, report.Total)
				case report.Returned < report.Total:
					return failedErrorf("%d of %d agent(s) did not return", report.Total-report.Returned, report.Total)
				}
				return nil
			}
		}
	}
	return scanner.Err()
}

type agentResult struct {
	AgentId string `json:"agent_id"`
	Status  string `json:"status"`
	Result  string `json:"result"`
	Error   string `json:"error"`
}

type jobReport struct {
	Id       string        `json:"id"`
	Function string        `json:"function"`
	Agents   []agentResult `json:"agents"`
	Returned int           `json:"returned"`
	Total    int           `json:"total"`
	Complete bool          `json:"complete"`
}

// groupQueryResults collapses a query's per-agent answers into "997 agents:
// nginx 1.24.0" rather than printing 997 lines.
//
// This is the half that makes a fleet-wide query worth having: a thousand
// structured blobs are no better than a thousand lines of grep, and the answer
// an operator wants is the distribution - which value, on how many hosts, and
// which hosts are the exception.
// Rows are grouped by their whole content, so identical answers collapse and
// the odd host stands alone - the same rule the console's fleet dry run uses.
// The most common group comes first, since the distribution's shape is the
// answer and the tail is what needs looking at, and each group names its hosts
// until there are too many to read, past which the count is the useful part and
// the list is noise.
func groupQueryResults(results []agentResult) {

	counts := map[string][]string{}
	order := []string{}

	for _, result := range results {
		if result.Error != "" {
			key := "error: " + result.Error
			if _, seen := counts[key]; !seen {
				order = append(order, key)
			}
			counts[key] = append(counts[key], result.AgentId)
			continue
		}
		for _, line := range strings.Split(strings.TrimSpace(result.Result), "\n") {
			if line == "" {
				continue
			}
			if _, seen := counts[line]; !seen {
				order = append(order, line)
			}
			counts[line] = append(counts[line], result.AgentId)
		}
	}

	sort.SliceStable(order, func(i, j int) bool {
		return len(counts[order[i]]) > len(counts[order[j]])
	})

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "AGENTS\tVALUE\tHOSTS")
	for _, line := range order {
		agents := counts[line]
		hosts := strings.Join(agents, ",")
		if len(agents) > 5 {
			hosts = strings.Join(agents[:5], ",") + fmt.Sprintf(",+%d more", len(agents)-5)
		}
		fmt.Fprintf(writer, "%d\t%s\t%s\n", len(agents), line, hosts)
	}
	writer.Flush()
}

// printAgentResult prints one agent's return, indenting a multi-line result.
func printAgentResult(result agentResult) {
	if result.Error != "" {
		fmt.Printf("  %s: FAILED %s\n", result.AgentId, result.Error)
		return
	}
	value := strings.TrimRight(result.Result, "\n")
	if strings.Contains(value, "\n") {
		fmt.Printf("  %s:\n", result.AgentId)
		for _, line := range strings.Split(value, "\n") {
			fmt.Printf("    %s\n", line)
		}
		return
	}
	fmt.Printf("  %s: %s\n", result.AgentId, value)
}

// cmdJobs lists fleet jobs and acts on one.
//
// `jobs cancel <id>` stops a rolling run before its next wave, and `jobs rerun
// <id>` re-dispatches to the hosts that failed, and only those. The listing is
// paged, with the total in the envelope, so a truncated view says so instead of
// looking like the whole history - and it says when there is more rather than
// letting a page read as the whole thing.
func cmdJobs(args []string) error {

	fs := flag.NewFlagSet("jobs", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	// The subcommand is matched before the id is checked, because `konfig jobs
	// cancel` with the id left off used to fall past both guards into showJob
	// and issue GET /jobs/cancel - so the operator believed they had cancelled a
	// job, and what happened was a 404 lookup of a job named "cancel".
	switch fs.Arg(0) {
	case "cancel", "rerun":
		if fs.NArg() < 2 {
			return usageErrorf("usage: konfig jobs %s <id>", fs.Arg(0))
		}
		if fs.Arg(0) == "cancel" {
			return o.cancelJob(fs.Arg(1))
		}
		return o.rerunJob(fs.Arg(1))
	}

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

	var listing struct {
		Items []jobReport `json:"items"`
		Total int         `json:"total"`
	}
	if err := json.Unmarshal(data, &listing); err != nil {
		return err
	}
	jobs := listing.Items

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ID\tFUNCTION\tRETURNED\tCOMPLETE")
	for _, job := range jobs {
		fmt.Fprintf(writer, "%s\t%s\t%d/%d\t%t\n", job.Id, job.Function, job.Returned, job.Total, job.Complete)
	}
	if err := writer.Flush(); err != nil {
		return err
	}
	if listing.Total > len(jobs) {
		fmt.Printf("\nshowing %d of %d; ?page=2 for the next\n", len(jobs), listing.Total)
	}
	return nil
}

// cancelJob stops a batched run before its next wave. It reports plainly what
// could not be stopped: work already dispatched is running on those hosts, and
// a CLI that said "cancelled" would be telling an operator something they would
// act on and that is not true.
func (o *opts) cancelJob(jobId string) error {

	data, err := o.do("POST", "/jobs/"+jobId+"/cancel", []byte("{}"))
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var reply struct {
		AlreadyDispatched int `json:"already_dispatched"`
	}
	if err := json.Unmarshal(data, &reply); err != nil {
		return err
	}

	fmt.Printf("job %s: remaining waves cancelled\n", jobId)
	if reply.AlreadyDispatched > 0 {
		fmt.Printf("  %d agent(s) were already sent this job and will still run it\n", reply.AlreadyDispatched)
	}
	return nil
}

// rerunJob re-dispatches a job to the agents that failed it. The rerun is a new
// job rather than a mutation of the old one, so the CLI prints the new id: the
// failed run stays in history as it happened, and following the retry means
// following a different job.
//
// An agent that has gone offline since is targeted and fails immediately
// rather than being skipped, so the rerun's own report is the honest place
// to read what happened - not this line.
func (o *opts) rerunJob(jobId string) error {

	data, err := o.do("POST", "/jobs/"+jobId+"/rerun", []byte("{}"))
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var reply struct {
		Job    jobReport `json:"job"`
		Agents []string  `json:"agents"`
	}
	if err := json.Unmarshal(data, &reply); err != nil {
		return err
	}

	fmt.Printf("job %s: rerunning on %d agent(s) that failed\n", reply.Job.Id, len(reply.Agents))
	for _, agentId := range reply.Agents {
		fmt.Printf("  %s\n", agentId)
	}
	fmt.Printf("\nkonfig jobs %s\n", reply.Job.Id)
	return nil
}

func (o *opts) showJob(jobId string) error {

	data, err := o.do("GET", "/jobs/"+jobId, nil)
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

	fmt.Printf("job %s (%s): %d/%d returned, complete=%t\n", job.Id, job.Function, job.Returned, job.Total, job.Complete)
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

	o.resolve()

	request, err := http.NewRequest("GET", o.endpoint+"/events/stream", nil)
	if err != nil {
		return err
	}
	if o.token != "" {
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: o.token})
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return unreachable(err, o.endpoint)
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
	AgentId   string                 `json:"agent_id"`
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
	if event.AgentId != "" {
		line += "  " + event.AgentId
	}
	if status, ok := event.Data["status"].(string); ok && status != "" {
		line += "  " + status
	}
	return line
}

// cmdReactors lists event→action rules. Reactors are declared in the config
// repo's konfig.hcl and reconciled by the controlplane, so there is no add/rm.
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
	default:
		return usageErrorf("unknown reactors action %q (list; reactors are declared in the config repo)", action)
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

// cmdOrchestrations lists and runs multi-agent workflows. Orchestrations are
// declared in the config repo's konfig.hcl and reconciled by the controlplane;
// running one remains a CLI action (a trigger, not a definition).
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
	case "run":
		return cmdOrchestrationsRun(rest)
	case "runs":
		return cmdOrchestrationRuns(rest)
	default:
		return usageErrorf("unknown orchestrations action %q (list, run, runs; orchestrations are declared in the config repo)", action)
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

// cmdOrchestrationsRun triggers a run and follows it: it polls the run and prints
// each step's outcome as it resolves, until the run finishes.
//
// Only announce terminal or running transitions, not the initial pending.
func cmdOrchestrationsRun(args []string) error {

	fs := flag.NewFlagSet("orchestrations run", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return usageErrorf("usage: konfig orchestrations run <name|id>")
	}

	id, err := o.orchestrationId(fs.Arg(0))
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

// orchestrationId resolves an orchestration name (unique within an org) to its
// id; a value that is already an id passes straight through.
func (o *opts) orchestrationId(target string) (string, error) {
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

// cmdSchedules lists cron-triggered runs. Schedules are declared in the config
// repo's konfig.hcl and reconciled by the controlplane, so there is no add/rm.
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
	default:
		return usageErrorf("unknown schedules action %q (list; schedules are declared in the config repo)", action)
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

func cmdApply(args []string) error {

	fs := flag.NewFlagSet("apply", flag.ExitOnError)
	o := bindCommon(fs)
	file := fs.String("f", "", "config document to apply")
	agent := fs.String("agent", "", "target agent id")
	profile := fs.String("profile", "", "target profile name (converge now)")
	describe(fs, synopsis{
		use:     "apply -f <file> --agent <id> | --profile <name>",
		summary: "push a config document to one agent, or converge a profile's agents now.",
		examples: []string{
			"konfig apply -f traefik.hcl --agent web-01",
			"konfig apply --profile 'web servers'    # converge, do not wait for the drift check",
		},
		notes: []string{`--agent is a per-machine override layered on top of the profiles that
match it. profiles, values and modules themselves are declared in the config
repo and cannot be written here: commit them instead.`},
	})
	fs.Parse(args)

	if *profile != "" {
		return o.convergeProfile(*profile)
	}

	if *file == "" || *agent == "" {
		return usageErrorf("usage: konfig apply -f <file> --agent <id>  (or --profile <name>)")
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

	id, err := o.profileId(name)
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

// profileId looks up a profile's id by name.
func (o *opts) profileId(name string) (string, error) {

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

// cmdTest dry-runs a document against the fleet, in a stable order so a CI log
// of a fleet dry run diffs against the last one.
func cmdTest(args []string) error {

	fs := flag.NewFlagSet("test", flag.ExitOnError)
	o := bindCommon(fs)
	agent := fs.String("agent", "", "target agent id")
	profile := fs.String("profile", "", "target profile name")
	describe(fs, synopsis{
		use:     "test --agent <id> | --profile <name>",
		summary: "dry run: report what a converge would change, writing nothing.",
		examples: []string{
			"konfig test --agent web-01",
			"konfig test --profile 'web servers'    # every agent the profile matches",
			"konfig test --agent web-01 -o json     # for a CI gate",
		},
		notes: []string{`exit status is 0 only when every dry run succeeded, so this can gate a
config-repo pull request. a file whose body differs reports a unified diff.`},
	})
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
		return o.pollTask(*agent, task.Id)

	case *profile != "":
		id, err := o.profileId(*profile)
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
		failed := []string{}
		for _, agentId := range sortedKeys(previews) {
			if err := o.pollTask(agentId, previews[agentId]); err != nil {
				failed = append(failed, agentId)
			}
		}
		if len(failed) > 0 {
			return failedErrorf("dry run failed on %d of %d agent(s): %s",
				len(failed), len(previews), strings.Join(failed, ", "))
		}
		return nil

	default:
		return usageErrorf("usage: konfig test --agent <id> | --profile <name>")
	}
}

// pollTask waits for a task to reach a terminal state and prints its report:
// the agent's per-resource "would change" lines for a dry run.
//
// A dry run whose task failed is not a successful dry run. Reporting the
// failure and exiting 0 is what made `konfig test` unusable as a CI gate:
// the report said one thing and the status said another.
func (o *opts) pollTask(agentId, taskId string) error {

	deadline := time.Now().Add(30 * time.Second)
	for {
		data, err := o.do("GET", "/tasks/"+taskId, nil)
		if err != nil {
			return err
		}

		var task types.Task
		if err := json.Unmarshal(data, &task); err != nil {
			return err
		}

		if task.Status == types.TaskStatusCompleted || task.Status == types.TaskStatusFailed {
			if o.output == "json" {
				printJSON(data)
			} else {
				report := task.Result
				if task.Error != "" {
					report = task.Error
				}
				fmt.Printf("%s:\n", agentId)
				for _, line := range strings.Split(strings.TrimRight(report, "\n"), "\n") {
					fmt.Printf("  %s\n", line)
				}
			}
			if task.Status == types.TaskStatusFailed {
				return failedErrorf("%s: dry run failed", agentId)
			}
			return nil
		}

		if time.Now().After(deadline) {
			return fmt.Errorf("%s: timed out waiting for dry-run report", agentId)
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
			return usageErrorf("usage: konfig files put <name> [-f <path>]")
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
			return usageErrorf("usage: konfig files get <name>")
		}
		data, err := o.do("GET", "/files/"+fs.Arg(1), nil)
		if err != nil {
			return err
		}
		os.Stdout.Write(data)
		return nil

	case "rm":
		if fs.NArg() < 2 {
			return usageErrorf("usage: konfig files rm <name>")
		}
		_, err := o.do("DELETE", "/files/"+fs.Arg(1), nil)
		return err

	default:
		return usageErrorf("unknown files action %q (list, put, get, rm)", action)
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
			return usageErrorf("usage: konfig git-source set <repo> [branch]")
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
		return usageErrorf("unknown git-source action %q (show, set, sync, rm)", action)
	}
}

// short truncates a hash for display.
func short(hash string) string {
	if len(hash) > 12 {
		return hash[:12]
	}
	return hash
}

// cmdSSHHosts lists the org's SSH inventory. Hosts are declared in the config
// repo's konfig.hcl and reconciled by the controlplane, so this is read-only.
func cmdSSHHosts(args []string) error {

	fs := flag.NewFlagSet("ssh-hosts", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	data, err := o.do("GET", "/ssh-hosts", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var hosts []types.SSHHost
	if err := json.Unmarshal(data, &hosts); err != nil {
		return err
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "NAME\tADDRESS\tUSER\tFACTS")
	for _, host := range hosts {
		facts := ""
		for key, value := range host.Facts {
			if facts != "" {
				facts += ","
			}
			facts += key + "=" + value
		}
		fmt.Fprintf(writer, "%s\t%s:%d\t%s\t%s\n", host.Name, host.Address, host.Port, host.User, facts)
	}
	return writer.Flush()
}

func cmdCompletion(args []string) error {
	if len(args) < 1 || args[0] != "bash" {
		return usageErrorf("usage: konfig completion bash")
	}
	fmt.Print(bashCompletion)
	return nil
}

const bashCompletion = `# konfig bash completion: source this or add to ~/.bashrc:
#   source <(konfig completion bash)
_konfig() {
  local commands="agents agent tasks state agent-profiles profiles values modules agent-token enrolments run jobs audit events reactors orchestrations schedules apply test plan files git-source ssh-hosts inventory vulnerabilities seal validate fmt version completion help"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "$commands" -- "${COMP_WORDS[1]}") )
  fi
}
complete -F _konfig konfig
`
