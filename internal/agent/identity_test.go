package agent

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The keypair is the durable identity: it must survive a restart, or the
// controlplane sees a different key for the same id on every boot and refuses
// the agent it just enrolled.
func TestIdentityPersistsItsKey(t *testing.T) {

	dir := t.TempDir()
	t.Setenv(stateDirEnv, dir)

	first := loadIdentity()
	if first.publicKey == "" {
		t.Fatal("no key was generated on first boot")
	}

	second := loadIdentity()
	if second.publicKey != first.publicKey {
		t.Errorf("the key changed across a restart:\n first  %s\n second %s", first.publicKey, second.publicKey)
	}
}

// The private key is this host's identity; a world-readable one is an identity
// any local user can take.
func TestIdentityKeyIsPrivate(t *testing.T) {

	dir := t.TempDir()
	t.Setenv(stateDirEnv, dir)
	loadIdentity()

	info, err := os.Stat(filepath.Join(dir, "agent.key"))
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("agent.key mode = %04o, want 0600", mode)
	}
}

// A corrupt key file must not stop the agent: it generates a new one and carries
// on, which costs a re-enrolment rather than a host that will not boot.
func TestIdentityRecoversFromACorruptKey(t *testing.T) {

	dir := t.TempDir()
	t.Setenv(stateDirEnv, dir)

	if err := os.WriteFile(filepath.Join(dir, "agent.key"), []byte("not-a-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	self := loadIdentity()
	if self.publicKey == "" {
		t.Error("a corrupt key left the agent with no identity")
	}
}

// The credential replaces the configured token once it exists, and the agent
// falls back to the token until then - which is what keeps a fleet converging
// against a controlplane that cannot enrol it.
//
// And it survives a restart, so an agent enrols once rather than on every
// boot.
func TestIdentityPrefersItsCredential(t *testing.T) {

	dir := t.TempDir()
	t.Setenv(stateDirEnv, dir)

	self := loadIdentity()
	if got := self.token("org-token"); got != "org-token" {
		t.Errorf("token before enrolment = %q, want the configured token", got)
	}

	self.saveCredential("issued-credential")
	if got := self.token("org-token"); got != "issued-credential" {
		t.Errorf("token after enrolment = %q, want the issued credential", got)
	}

	restarted := loadIdentity()
	if got := restarted.token("org-token"); got != "issued-credential" {
		t.Errorf("token after a restart = %q, want the issued credential", got)
	}

	info, err := os.Stat(filepath.Join(dir, "agent.credential"))
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("agent.credential mode = %04o, want 0600", mode)
	}
}

// The retry loop has to tell a condition that will resolve itself from one that
// will not.
//
// Retrying was added because enrolment got one attempt and the common failure -
// the controlplane being seconds behind the broker - left the agent on the
// organisation's shared token for the life of the process. Retrying everything
// forever trades that for a different bug: "this id is already enrolled with a
// different key" is the controlplane telling an operator to revoke something,
// and asking again every couple of minutes never changes the answer.
//
// Which of the two a refusal is, is the controlplane's to say, and the default
// has to be "keep trying". Deciding it agent-side by the text, or by treating
// every refusal alike, is what put three agents on a shared token for sixteen
// hours: they raced the first sign-in, were told the token was not recognised,
// stopped asking, and were never told again. The cases below are the whole
// contract, and the two transient ones are the regression.
func TestEnrolmentOutcomesAreTerminalOrNot(t *testing.T) {

	cases := []struct {
		name     string
		reply    types.EnrolReply
		stopping bool
		why      string
	}{
		{
			name:     "a credential is the end of it",
			reply:    types.EnrolReply{Credential: "issued"},
			stopping: true,
			why:      "an enrolled agent has nothing left to ask for",
		},
		{
			name:     "a terminal refusal needs an operator, not another request",
			reply:    types.EnrolReply{Error: "agent id is already enrolled with a different key; revoke it first", Terminal: true},
			stopping: true,
			why:      "retrying logs a warning every couple of minutes forever about something asking cannot fix",
		},
		{
			name:     "an unbound enrolment token is a race, not a verdict",
			reply:    types.EnrolReply{Error: "enrolment token not recognised"},
			stopping: false,
			why:      "the token is bound when somebody first signs in, so an agent that started first must keep asking rather than spend its life on the organisation's shared token",
		},
		{
			name:     "a controlplane without a database has not answered yet",
			reply:    types.EnrolReply{Error: "enrolment requires a controlplane with a database"},
			stopping: false,
			why:      "a refusal the controlplane does not mark terminal is transient, and giving up on it is how a whole fleet stays unenrolled",
		},
		{
			name:     "pending is waiting on a human and resolves on its own",
			reply:    types.EnrolReply{Status: types.EnrolmentPending},
			stopping: false,
			why:      "an approved agent must pick up its credential without being restarted",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			self := &identity{publicKey: "a-public-key", dir: t.TempDir()}

			reply := tc.reply
			stop := self.decide(&reply)

			if stop != tc.stopping {
				t.Errorf("stop = %v, want %v: %s", stop, tc.stopping, tc.why)
			}
		})
	}
}

// A transport failure is the controlplane not being there, which is exactly the
// case the retry exists for.
func TestAnUnreachableControlplaneIsRetried(t *testing.T) {

	self := &identity{publicKey: "a-public-key", dir: t.TempDir()}

	if self.decide(nil) {
		t.Error("a failed request stopped the retry; this is the failure retrying was added for")
	}
}
