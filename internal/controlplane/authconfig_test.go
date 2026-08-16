package controlplane

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// An empty signing key must fail closed: authentication is switched on whenever
// postgres is configured, and an empty HMAC key verifies a token anyone can sign,
// so starting would serve forgeable sessions for every organisation.
func TestCheckAuthConfigRejectsEmptySigningKey(t *testing.T) {
	for name, key := range map[string]string{
		"unset":      "",
		"whitespace": "   ",
		"newline":    "\n",
		"tab":        "\t",
	} {
		t.Run(name, func(t *testing.T) {
			err := checkAuthConfig(variables.ServerServiceConfiguration{JwtSigningToken: key})
			if err == nil {
				t.Fatal("expected an error for an empty signing key, got nil")
			}
			if !strings.Contains(err.Error(), "JWT_SIGNING_TOKEN") {
				t.Errorf("error should name the variable an operator has to set, got %q", err)
			}
		})
	}
}

// A present key is accepted. A short one is weak rather than free to forge, so it
// warns and starts: failing would lock an operator out of a running deployment on
// upgrade, which is a worse outcome than a logged warning.
func TestCheckAuthConfigAcceptsPresentSigningKey(t *testing.T) {
	for name, key := range map[string]string{
		"short":       "short-but-set",
		"exactly 32":  strings.Repeat("k", recommendedSigningKeyBytes),
		"long":        strings.Repeat("k", 64),
		"padded":      "  a real key that happens to be padded  ",
		"punctuation": "!@#$%^&*()_+-=[]{}|;:,.<>?",
	} {
		t.Run(name, func(t *testing.T) {
			if err := checkAuthConfig(variables.ServerServiceConfiguration{JwtSigningToken: key}); err != nil {
				t.Fatalf("expected a present key to be accepted, got %v", err)
			}
		})
	}
}
