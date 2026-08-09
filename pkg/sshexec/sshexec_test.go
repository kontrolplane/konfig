package sshexec

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestConfigEnabled(t *testing.T) {
	cases := []struct {
		config Config
		want   bool
	}{
		{Config{}, false},
		{Config{PrivateKeyPath: "/k"}, false},
		{Config{KnownHostsPath: "/kh"}, false},
		{Config{PrivateKeyPath: "/k", KnownHostsPath: "/kh"}, true},
	}
	for _, testCase := range cases {
		if testCase.config.Enabled() != testCase.want {
			t.Errorf("%+v Enabled() = %v, want %v", testCase.config, testCase.config.Enabled(), testCase.want)
		}
	}
}

func TestRunUnconfiguredFailsClosed(t *testing.T) {
	_, err := Run(Config{}, types.SSHHost{Address: "10.0.0.1", User: "root", Port: 22}, "true")
	if err == nil || !strings.Contains(err.Error(), "ssh not configured") {
		t.Fatalf("expected a not-configured error, got %v", err)
	}
}

func TestRunMissingKeyFile(t *testing.T) {
	config := Config{PrivateKeyPath: "/nonexistent/key", KnownHostsPath: "/nonexistent/known_hosts"}
	_, err := Run(config, types.SSHHost{Address: "10.0.0.1", User: "root", Port: 22}, "true")
	if err == nil || !strings.Contains(err.Error(), "reading ssh key") {
		t.Fatalf("expected a key-read error, got %v", err)
	}
}
