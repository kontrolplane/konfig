package queries

import (
	"bytes"
	"testing"

	"github.com/kontrolplane/konfig/pkg/secrets"
)

// The org keypair is what opens the ENC[...] values committed to a config repo.
// The private half is stored encrypted under the controlplane master key, and
// everything below is about the two ways that can go wrong quietly: issuing a
// second keypair for an organisation that already has one, which makes every
// value sealed against the first unopenable forever, and returning one
// organisation's private key to another, which makes the boundary between
// tenants' secrets no boundary at all.

func masterKey() []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	return key
}

// The keypair is issued once and then it is fixed. EnsureOrgKeypair is called
// before every seal and every open, so it has to be a lookup after the first
// time: a second keypair would leave every value already committed to the repo
// sealed against a public key nothing holds the private half of.
func TestEnsureOrgKeypairIssuesOnceAndOpensWhatItSealed(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_org_key_test")
	master := masterKey()

	public, err := EnsureOrgKeypair(db, mine, master)
	if err != nil {
		t.Fatal(err)
	}
	if len(public) == 0 {
		t.Fatal("no public key was issued")
	}

	again, err := EnsureOrgKeypair(db, mine, master)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(public, again) {
		t.Fatal("a second call issued a new keypair: every value sealed against the first is now unopenable")
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM org_keys WHERE organisation_id = $1`, mine); got != 1 {
		t.Errorf("the organisation holds %d keypairs, want exactly one", got)
	}

	sealed, err := secrets.Seal(public, "hunter2")
	if err != nil {
		t.Fatal(err)
	}

	storedPublic, private, err := OrgPrivateKey(db, mine, master)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(storedPublic, public) {
		t.Error("the public key read back is not the one that was issued")
	}

	opened, err := secrets.Open(storedPublic, private, sealed)
	if err != nil {
		t.Fatal(err)
	}
	if opened != "hunter2" {
		t.Errorf("opened %q, want the value that was sealed", opened)
	}
}

// One keypair per organisation, and they are genuinely different. Two tenants
// sharing a keypair would mean either could open the other's committed secrets.
func TestOrgKeypairsAreDistinctPerOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_org_key_scope_test")
	master := masterKey()

	ours, err := EnsureOrgKeypair(db, mine, master)
	if err != nil {
		t.Fatal(err)
	}
	other, err := EnsureOrgKeypair(db, theirs, master)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(ours, other) {
		t.Fatal("two organisations were issued the same keypair: either could open the other's secrets")
	}

	sealed, err := secrets.Seal(ours, "ours only")
	if err != nil {
		t.Fatal(err)
	}

	theirPublic, theirPrivate, err := OrgPrivateKey(db, theirs, master)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := secrets.Open(theirPublic, theirPrivate, sealed); err == nil {
		t.Error("another organisation's keypair opened a value sealed for this one")
	}
}

// The private key is encrypted at rest under the master key, which is what makes
// a database dump on its own insufficient. The stored bytes must not be the key,
// and the wrong master key must fail rather than return something usable.
func TestOrgPrivateKeyIsEncryptedAtRest(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_org_key_at_rest_test")
	master := masterKey()

	if _, err := EnsureOrgKeypair(db, mine, master); err != nil {
		t.Fatal(err)
	}

	_, private, err := OrgPrivateKey(db, mine, master)
	if err != nil {
		t.Fatal(err)
	}

	var stored []byte
	if err := db.QueryRow(`SELECT encrypted_private_key FROM org_keys WHERE organisation_id = $1`, mine).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(stored, private) {
		t.Error("the private key is stored verbatim: a database dump is the whole secret")
	}
	if bytes.Contains(stored, private) {
		t.Error("the plaintext private key appears inside the stored value")
	}

	wrong := masterKey()
	wrong[0] ^= 0xff
	if _, _, err := OrgPrivateKey(db, mine, wrong); err == nil {
		t.Error("the wrong master key decrypted the private key")
	}
}

// Secrets are opt-in: without KONFIG_MASTER_KEY there is nothing to encrypt the
// private half with, and issuing a keypair anyway would put an unprotected key in
// the database. The error names the setting, because "secrets do not work" with
// no explanation is the failure an operator cannot act on.
func TestOrgKeypairRefusesWithoutAMasterKey(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_org_key_disabled_test")

	if _, err := EnsureOrgKeypair(db, mine, nil); err == nil {
		t.Error("a keypair was issued with secrets disabled")
	}
	if _, _, err := OrgPrivateKey(db, mine, nil); err == nil {
		t.Error("a private key was read with secrets disabled")
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM org_keys`); got != 0 {
		t.Errorf("%d keypairs were stored despite secrets being disabled", got)
	}
}

// An organisation that never sealed anything has no keypair, and asking for one
// reports that rather than inventing an empty key that would "open" nothing and
// fail confusingly further down.
func TestOrgPrivateKeyReportsWhenThereIsNone(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_org_key_missing_test")

	if _, _, err := OrgPrivateKey(db, mine, masterKey()); err == nil {
		t.Error("an organisation with no keypair returned one")
	}
}

// A keypair holds an organisation open. org_keys references organisations
// without ON DELETE CASCADE, so the delete is refused rather than orphaning a
// private key that still decrypts and that nobody owns any more.
//
// Refusing is the safe half of the behaviour and is what this pins. The
// unsafe half is above the database: AcceptInvitation disposes of an
// organisation whose last member left, and it deletes only that organisation's
// invitations and teams first - the keypair, and every profile, value, module,
// file, reactor, schedule, orchestration and ssh_host, all reference
// organisations the same way. The delete then fails exactly as it does here, and
// the return is not checked, so the organisation is silently left behind. That
// is reported as a bug rather than asserted here as correct.
func TestAnOrganisationHoldingAKeypairCannotBeDeleted(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_org_key_cascade_test")

	if _, err := EnsureOrgKeypair(db, mine, masterKey()); err != nil {
		t.Fatal(err)
	}

	if _, err := db.Exec(`DELETE FROM organisations WHERE id = $1`, mine); err == nil {
		t.Fatal("the organisation was deleted while its keypair still referenced it")
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM org_keys WHERE organisation_id = $1`, mine); got != 1 {
		t.Errorf("the keypair went anyway: %d rows", got)
	}

	// Removing the keypair first is what makes the organisation disposable, and
	// this is the sequence any correct disposal has to follow.
	if _, err := db.Exec(`DELETE FROM org_keys WHERE organisation_id = $1`, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM organisations WHERE id = $1`, mine); err != nil {
		t.Errorf("the organisation could not be deleted once its keypair was gone: %v", err)
	}
}
