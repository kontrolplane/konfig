package agent

import (
	"os"
	"path/filepath"
	"testing"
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
