package main

import (
	"flag"
	"strings"
	"testing"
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
	// The endpoint is not a credential, but it is resolved the same way, so keeping
	// it out of the default proves the mechanism rather than a one-off exclusion.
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
func TestOptsResolveFallsBackToLocalhost(t *testing.T) {

	t.Setenv("KONFIG_ENDPOINT", "")
	t.Setenv("KONFIG_TOKEN", "")
	// os.UserConfigDir reads XDG_CONFIG_HOME on unix but $HOME/Library/Application
	// Support on darwin, so both have to be redirected or this reads the developer's
	// real config file - which holds a live session token.
	empty := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", empty)
	t.Setenv("HOME", empty)

	o := &opts{}
	o.resolve()
	if o.endpoint != "http://localhost:8080" {
		t.Errorf("endpoint = %q, want the localhost fallback", o.endpoint)
	}
	// Length, never the value: a failing assertion must not print a credential into
	// CI output, which is the same mistake this file's other test exists to prevent.
	if o.token != "" {
		t.Errorf("token is set (%d bytes), want empty with no source configured", len(o.token))
	}
}
