package secrets

import (
	"encoding/base64"
	"testing"
)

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

// Every way a sealed value can be wrong, and the one property that matters for
// all of them: they fail closed, with an error, and never return a plaintext.
//
// This is the only code in konfig where a permissive parser is a disclosure
// rather than a bug. A value committed to a git repository is read by whatever
// the controlplane happens to be running when the repo syncs, which may be a
// build newer than the one that sealed it, and the input is attacker-influenced
// by construction: the whole design is that anyone can seal, because the public
// key is public. So the inputs below are the ones an attacker or a bad merge
// produces - a truncated literal, a flipped byte, a value sealed to somebody
// else's key - and none of them may open.
func TestOpenRefusesEverythingItCannotAuthenticate(t *testing.T) {

	public, private, err := GenerateKeypair()
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := Seal(public, "hunter2")
	if err != nil {
		t.Fatal(err)
	}

	// flip one byte of the ciphertext. the box is authenticated, so this must be
	// refused rather than opened into something else - a silently mangled
	// plaintext would be converged onto a host as if it were the secret.
	body := sealed[len(prefix) : len(sealed)-len(suffix)]
	tampered := prefix + flipOneCharacter(t, body) + suffix

	otherPublic, _, _ := GenerateKeypair()
	otherSealed, _ := Seal(otherPublic, "someone else's secret")

	cases := map[string]string{
		"an empty string":                     "",
		"a plain value that was never sealed": "hunter2",
		"an unterminated literal":             "ENC[abcd",
		"a literal with no opening":           "abcd]",
		"an empty payload":                    "ENC[]",
		"a payload that is not base64":        "ENC[not base64 at all!!]",
		"a payload too short to be a box":     "ENC[YWJj]",
		"a tampered ciphertext":               tampered,
		"a value sealed to another org":       otherSealed,
	}

	for name, value := range cases {
		t.Run(name, func(t *testing.T) {
			opened, err := Open(public, private, value)
			if err == nil {
				t.Errorf("opened %q as %q, and it should have been refused", value, opened)
			}
			if opened != "" {
				t.Errorf("a refused value still returned a plaintext: %q", opened)
			}
		})
	}
}

// flipOneCharacter changes a single base64 character, which changes a byte of
// the ciphertext underneath it.
func flipOneCharacter(t *testing.T, encoded string) string {
	t.Helper()

	if len(encoded) < 8 {
		t.Fatalf("ciphertext is implausibly short: %q", encoded)
	}
	swapped := []byte(encoded)
	if swapped[4] == 'A' {
		swapped[4] = 'B'
	} else {
		swapped[4] = 'A'
	}
	return string(swapped)
}

// A key of the wrong length is a configuration error, and it has to be one at
// every entry point rather than only at the one an operator happens to use
// first: a 31-byte key silently padded to 32 would seal values that the
// correctly-configured half of a deployment cannot open.
func TestKeysMustBeTheRightLength(t *testing.T) {

	public, private, _ := GenerateKeypair()
	short := make([]byte, 31)
	long := make([]byte, 33)

	for _, key := range [][]byte{nil, {}, short, long} {
		if _, err := Seal(key, "x"); err == nil {
			t.Errorf("sealed to a %d-byte public key", len(key))
		}
		if _, err := EncryptPrivateKey(key, private); err == nil {
			t.Errorf("wrapped a private key with a %d-byte master key", len(key))
		}
	}

	sealed, err := Seal(public, "x")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Open(public, short, sealed); err == nil {
		t.Error("opened with a short private key")
	}
	if _, err := Open(short, private, sealed); err == nil {
		t.Error("opened with a short public key")
	}
}

// An empty secret is a real value - an optional token that is deliberately
// blank - and it must round-trip as itself rather than as an error or as a
// missing value. Sealing it is also what keeps the *fact* that a secret exists
// from leaking through its length being zero.
func TestSealingAnEmptyValue(t *testing.T) {

	public, private, _ := GenerateKeypair()

	sealed, err := Seal(public, "")
	if err != nil {
		t.Fatalf("sealing an empty value: %v", err)
	}
	if !IsSealed(sealed) {
		t.Fatalf("an empty value sealed to %q, which is not an ENC literal", sealed)
	}

	opened, err := Open(public, private, sealed)
	if err != nil {
		t.Fatalf("opening an empty value: %v", err)
	}
	if opened != "" {
		t.Errorf("an empty value opened as %q", opened)
	}
}

// Sealing is randomised, and it has to stay that way. An anonymous box generates
// an ephemeral keypair per seal, so the same plaintext sealed twice produces two
// different literals - which is what stops a committed config from leaking that
// two hosts share a password, or that a rotated secret was rotated back to its
// old value. A deterministic seal would make every one of those a diff anyone
// with the repository can read.
func TestSealingIsNotDeterministic(t *testing.T) {

	public, private, _ := GenerateKeypair()

	seen := map[string]bool{}
	for range 8 {
		sealed, err := Seal(public, "the same secret")
		if err != nil {
			t.Fatal(err)
		}
		if seen[sealed] {
			t.Fatal("two seals of the same plaintext produced the same literal: a committed " +
				"config would leak which values are equal")
		}
		seen[sealed] = true

		opened, err := Open(public, private, sealed)
		if err != nil || opened != "the same secret" {
			t.Fatalf("round trip: got %q err=%v", opened, err)
		}
	}
}

// The private key at rest is wrapped with a random nonce, so the same key wraps
// differently each time - the same argument as above, one layer down - and the
// stored form is refused if it is truncated or altered. A truncated row is what a
// half-finished write or a bad restore produces, and unwrapping it into
// something is worse than failing.
func TestStoredPrivateKeysAreAuthenticated(t *testing.T) {

	master := make([]byte, 32)
	for i := range master {
		master[i] = byte(i)
	}
	_, private, _ := GenerateKeypair()

	first, err := EncryptPrivateKey(master, private)
	if err != nil {
		t.Fatal(err)
	}
	second, err := EncryptPrivateKey(master, private)
	if err != nil {
		t.Fatal(err)
	}
	if string(first) == string(second) {
		t.Error("wrapping the same key twice produced the same ciphertext: the nonce is not random")
	}

	t.Run("a truncated row is refused", func(t *testing.T) {
		// shorter than the nonce, which is the case the length check exists for:
		// without it the copy would read a partial nonce and open against it.
		if _, err := DecryptPrivateKey(master, first[:20]); err == nil {
			t.Error("unwrapped a row shorter than its nonce")
		}
		// past the nonce but into the box.
		if _, err := DecryptPrivateKey(master, first[:len(first)-4]); err == nil {
			t.Error("unwrapped a truncated box")
		}
		if _, err := DecryptPrivateKey(master, nil); err == nil {
			t.Error("unwrapped an empty row")
		}
	})

	t.Run("a tampered row is refused", func(t *testing.T) {
		tampered := append([]byte{}, first...)
		tampered[len(tampered)-1] ^= 0xff
		if _, err := DecryptPrivateKey(master, tampered); err == nil {
			t.Error("unwrapped a row whose ciphertext was altered")
		}

		// altering the nonce rather than the body must fail the same way.
		nonce := append([]byte{}, first...)
		nonce[0] ^= 0xff
		if _, err := DecryptPrivateKey(master, nonce); err == nil {
			t.Error("unwrapped a row whose nonce was altered")
		}
	})
}

// ParseMasterKey is the boundary between an environment variable and a key, and
// its empty case is a feature rather than an error: no master key means secrets
// are off, which a deployment that does not use them is entitled to. Everything
// else it accepts has to be exactly 32 bytes, because every caller passes the
// result straight to a primitive that requires it.
func TestParseMasterKeyBoundaries(t *testing.T) {

	t.Run("a valid key decodes to 32 bytes", func(t *testing.T) {
		key, err := ParseMasterKey(base64.StdEncoding.EncodeToString(make([]byte, 32)))
		if err != nil {
			t.Fatalf("a 32-byte key was refused: %v", err)
		}
		if len(key) != 32 {
			t.Errorf("decoded to %d bytes", len(key))
		}
	})

	refused := map[string]string{
		"not base64":        "!!!!",
		"31 bytes":          base64.StdEncoding.EncodeToString(make([]byte, 31)),
		"33 bytes":          base64.StdEncoding.EncodeToString(make([]byte, 33)),
		"a hex-looking key": "0000000000000000000000000000000000000000000000000000000000000000",
	}
	for name, encoded := range refused {
		t.Run(name, func(t *testing.T) {
			if key, err := ParseMasterKey(encoded); err == nil {
				t.Errorf("accepted %q as a %d-byte key", encoded, len(key))
			}
		})
	}

	t.Run("a newline from a pasted .env is tolerated", func(t *testing.T) {
		// encoding/base64 ignores \r and \n, so a key pasted into a .env file
		// with a trailing newline decodes to the same 32 bytes rather than to a
		// key that differs from the one on the other node. Pinned because it is
		// the most likely bad input there is and the tolerance is the decoder's
		// rather than this function's: a hand-rolled decoder swapped in here
		// would turn a stray newline into a deployment that cannot open its own
		// secrets, with the two nodes disagreeing rather than failing.
		clean := base64.StdEncoding.EncodeToString(make([]byte, 32))

		key, err := ParseMasterKey(clean + "\n")
		if err != nil {
			t.Fatalf("a key with a trailing newline was refused: %v", err)
		}

		same, err := ParseMasterKey(clean)
		if err != nil {
			t.Fatal(err)
		}
		if string(key) != string(same) {
			t.Error("a trailing newline changed the key, so two nodes configured from the " +
				"same value would disagree")
		}
	})
}

// IsSealed decides whether a config value is a secret at all, so it runs over
// every string in every document. It is a pure shape check - it says nothing
// about whether the value opens - and the cases below are the ones where a
// looser check would either treat prose as a secret or miss a real one.
func TestIsSealed(t *testing.T) {

	cases := map[string]bool{
		"ENC[abcd]":              true,
		"ENC[]":                  true,
		"ENC[a]b]":               true,
		"":                       false,
		"ENC":                    false,
		"ENC[":                   false,
		"abcd]":                  false,
		"enc[abcd]":              false,
		" ENC[abcd]":             false,
		"ENC[abcd] ":             false,
		"prefix ENC[abcd]":       false,
		"see ENC[abcd] for this": false,
	}

	for value, want := range cases {
		if got := IsSealed(value); got != want {
			t.Errorf("IsSealed(%q) = %v, want %v", value, got, want)
		}
	}
}
