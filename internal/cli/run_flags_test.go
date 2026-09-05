package cli

import (
	"flag"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Go's flag package stops parsing at the first non-flag token, so a targeting
// flag written after the function was parsed as an argument and silently dropped.
// An empty selector matches every agent, so `konfig run command ... --fact role=web`
// ran a root shell on the whole fleet while looking like a narrow run. Only konfig's
// own flag names are rejected: an argument to the command being run may legitimately
// start with a dash.
func TestMisplacedFlag(t *testing.T) {

	cases := map[string]struct {
		args []string
		want string
	}{
		"fact after the function":     {[]string{"--fact", "role=web"}, "--fact"},
		"single-dash fact":            {[]string{"-fact", "role=web"}, "--fact"},
		"fact with an equals":         {[]string{"--fact=role=web"}, "--fact"},
		"batch after the function":    {[]string{"--batch", "10%"}, "--batch"},
		"token after the function":    {[]string{"--token", "abc"}, "--token"},
		"endpoint after the function": {[]string{"--endpoint", "http://x"}, "--endpoint"},
		"output after the function":   {[]string{"-o", "json"}, "--o"},
		"flag among other args":       {[]string{"something", "--fact", "role=web"}, "--fact"},
		"no args at all":              {nil, ""},
		"plain command args":          {[]string{"ls"}, ""},
		"command args with a dash":    {[]string{"ls", "-la"}, ""},
		"command args with long dash": {[]string{"systemctl", "--now", "enable", "x"}, ""},
		"quoted command line":         {[]string{"rm -rf /tmp/scratch"}, ""},
		"a dash that is not our flag": {[]string{"-v"}, ""},
		"package name, not a flag":    {[]string{"nginx"}, ""},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if got := misplacedFlag(tc.args); got != tc.want {
				t.Errorf("misplacedFlag(%q) = %q, want %q", tc.args, got, tc.want)
			}
		})
	}
}

// `flag.PrintDefaults` prints DefValue verbatim, so resolving the token into the
// flag's default meant every `konfig <cmd> -h` printed the caller's session JWT
// into the terminal, CI logs, and any pasted bug report. The defaults must stay
// empty; precedence belongs in resolve().
//
// The endpoint is not a credential, but it is resolved the same way, so
// keeping it out of the default proves the mechanism rather than a one-off
// exclusion.
func TestBindCommonKeepsCredentialsOutOfHelp(t *testing.T) {

	t.Setenv("KONFIG_TOKEN", "a-real-looking-session-jwt")
	t.Setenv("KONFIG_ENDPOINT", "https://controlplane.internal")

	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	var help strings.Builder
	fs.SetOutput(&help)
	bindCommon(fs)
	fs.PrintDefaults()

	if strings.Contains(help.String(), "a-real-looking-session-jwt") {
		t.Errorf("help output leaked the token:\n%s", help.String())
	}
	if strings.Contains(help.String(), "controlplane.internal") {
		t.Errorf("help output leaked the resolved endpoint:\n%s", help.String())
	}
}

// resolve applies environment then config-file precedence after Parse, and an
// explicit flag still wins.
func TestOptsResolvePrecedence(t *testing.T) {

	t.Setenv("KONFIG_TOKEN", "from-env")
	t.Setenv("KONFIG_ENDPOINT", "http://from-env")

	t.Run("environment fills an unset flag", func(t *testing.T) {
		o := &opts{}
		o.resolve()
		if o.token != "from-env" || o.endpoint != "http://from-env" {
			t.Errorf("got endpoint=%q token=%q", o.endpoint, o.token)
		}
	})

	t.Run("an explicit flag wins", func(t *testing.T) {
		o := &opts{endpoint: "http://from-flag", token: "from-flag"}
		o.resolve()
		if o.token != "from-flag" || o.endpoint != "http://from-flag" {
			t.Errorf("got endpoint=%q token=%q", o.endpoint, o.token)
		}
	})

	t.Run("idempotent", func(t *testing.T) {
		o := &opts{}
		o.resolve()
		o.token = "changed-after-resolve"
		o.resolve()
		if o.token != "changed-after-resolve" {
			t.Errorf("a second resolve overwrote state: %q", o.token)
		}
	})
}

// With no environment and no config file the endpoint falls back to the bare
// binary's port, which is what `konfig agents` against a fresh checkout hits.
//
// os.UserConfigDir reads XDG_CONFIG_HOME on unix but
// $HOME/Library/Application Support on darwin, so both have to be
// redirected or this reads the developer's real config file - which holds a
// live session token. Length, never the value: a failing assertion must not
// print a credential into CI output, which is the same mistake this file's
// other test exists to prevent.
func TestOptsResolveFallsBackToLocalhost(t *testing.T) {

	t.Setenv("KONFIG_ENDPOINT", "")
	t.Setenv("KONFIG_TOKEN", "")
	empty := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", empty)
	t.Setenv("HOME", empty)

	o := &opts{}
	o.resolve()
	if o.endpoint != "http://localhost:8080" {
		t.Errorf("endpoint = %q, want the localhost fallback", o.endpoint)
	}
	if o.token != "" {
		t.Errorf("token is set (%d bytes), want empty with no source configured", len(o.token))
	}
}

// The selector language has five operators and --fact could reach two, so
// "everything except prod" - a routine compound match - was declarable in
// konfig.hcl and impossible from the CLI.
// A glob still switches to matches, as it always did; spacing inside an `in`
// list is the author's business rather than the parser's; and an empty value is
// a legitimate equals, meaning the fact is set to nothing.
func TestParseFactOperators(t *testing.T) {

	cases := []struct {
		fact     string
		operator types.SelectorOperator
		key      string
		value    string
		values   []string
	}{
		{fact: "role=web", operator: types.OperatorEquals, key: "role", value: "web"},
		{fact: "host=web-*", operator: types.OperatorMatches, key: "host", value: "web-*"},
		{fact: "env!=prod", operator: types.OperatorNotEquals, key: "env", value: "prod"},
		{fact: "env in prod,staging", operator: types.OperatorIn, key: "env", values: []string{"prod", "staging"}},
		{fact: "env in  prod , staging ", operator: types.OperatorIn, key: "env", values: []string{"prod", "staging"}},
		{fact: "datacenter", operator: types.OperatorExists, key: "datacenter"},
		{fact: "role=", operator: types.OperatorEquals, key: "role", value: ""},
	}

	for _, tc := range cases {
		got, err := parseFact(tc.fact)
		if err != nil {
			t.Errorf("parseFact(%q) errored: %v", tc.fact, err)
			continue
		}
		if got.Fact != tc.key || got.Operator != tc.operator || got.Value != tc.value {
			t.Errorf("parseFact(%q) = %+v, want %s %s %q", tc.fact, got, tc.key, tc.operator, tc.value)
		}
		if len(tc.values) > 0 && strings.Join(got.Values, ",") != strings.Join(tc.values, ",") {
			t.Errorf("parseFact(%q) values = %v, want %v", tc.fact, got.Values, tc.values)
		}
	}
}

// != must be read before =, or `role!=web` parses as the fact "role!" equalling
// "web": a selector that matches nothing and explains nothing.
func TestParseFactReadsNotEqualsBeforeEquals(t *testing.T) {

	got, err := parseFact("role!=web")
	if err != nil {
		t.Fatal(err)
	}
	if got.Fact != "role" || got.Operator != types.OperatorNotEquals {
		t.Errorf("parseFact(role!=web) = %+v, want role not_equals web", got)
	}
}

// TestParseFactRejectsNonsense checks a mistyped operator does not read as a
// bare existence test, which would silently match every agent carrying that
// fact. `role = web` is deliberately not in the list: spaces around a real
// operator are a spelling rather than a mistake, and it parses as equals.
func TestParseFactRejectsNonsense(t *testing.T) {

	for _, fact := range []string{"=web", "", "env in ", "  ", "role web"} {
		if got, err := parseFact(fact); err == nil {
			t.Errorf("parseFact(%q) = %+v, want an error", fact, got)
		}
	}
}
