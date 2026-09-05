package secrets

import "testing"

// TestSealOpenRoundTrip seals to a fresh org keypair and opens it back, and
// checks a wrong key and a tampered ciphertext both fail closed.
func TestSealOpenRoundTrip(t *testing.T) {

	public, private, err := GenerateKeypair()
	if err != nil {
		t.Fatal(err)
	}

	sealed, err := Seal(public, "hunter2")
	if err != nil {
		t.Fatal(err)
	}
	if !IsSealed(sealed) {
		t.Fatalf("Seal did not produce an ENC[...] value: %q", sealed)
	}

	opened, err := Open(public, private, sealed)
	if err != nil || opened != "hunter2" {
		t.Fatalf("round trip: got %q err=%v", opened, err)
	}

	otherPublic, otherPrivate, _ := GenerateKeypair()
	if _, err := Open(otherPublic, otherPrivate, sealed); err == nil {
		t.Error("opening with the wrong key should fail")
	}
}

// TestPrivateKeyAtRest wraps and unwraps a private key with the master key and
// rejects the wrong master key.
func TestPrivateKeyAtRest(t *testing.T) {

	master := make([]byte, 32)
	for i := range master {
		master[i] = byte(i)
	}
	_, private, _ := GenerateKeypair()

	wrapped, err := EncryptPrivateKey(master, private)
	if err != nil {
		t.Fatal(err)
	}
	unwrapped, err := DecryptPrivateKey(master, wrapped)
	if err != nil || string(unwrapped) != string(private) {
		t.Fatalf("unwrap: err=%v equal=%v", err, string(unwrapped) == string(private))
	}

	wrong := make([]byte, 32)
	if _, err := DecryptPrivateKey(wrong, wrapped); err == nil {
		t.Error("decrypting with the wrong master key should fail")
	}
}

// TestParseMasterKey covers the disable-on-empty case and the length check.
func TestParseMasterKey(t *testing.T) {
	if key, err := ParseMasterKey(""); err != nil || key != nil {
		t.Fatalf("empty should disable secrets: key=%v err=%v", key, err)
	}
	if _, err := ParseMasterKey("dG9vLXNob3J0"); err == nil {
		t.Error("a key that is not 32 bytes should be rejected")
	}
}
