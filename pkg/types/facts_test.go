package types

import "testing"

// The fingerprint is a protocol between two processes: the agent hashes what it
// collected, the controlplane hashes what it stored, and equality is taken to
// mean "these facts are the same". Every property that inference rests on is
// pinned here, because a disagreement between the two sides would look like a
// fact that never propagates rather than like a bug in a hash.

func TestFingerprintIsStableAcrossMapOrder(t *testing.T) {

	// Go randomises map iteration deliberately, so a fingerprint taken in
	// iteration order would differ between two calls on the same facts and the
	// controlplane would rewrite the row on every beat - the exact cost this
	// exists to remove. Built as separate maps so the literals genuinely differ
	// in insertion order.
	left := map[string]string{"os": "linux", "arch": "arm64", "kernel": "6.1.0"}
	right := map[string]string{"kernel": "6.1.0", "arch": "arm64", "os": "linux"}

	first := FactsFingerprint(left)
	for range 32 {
		if again := FactsFingerprint(left); again != first {
			t.Fatalf("fingerprint is not stable across calls: %q then %q", first, again)
		}
	}
	if got := FactsFingerprint(right); got != first {
		t.Errorf("insertion order changed the fingerprint: %q vs %q", got, first)
	}
}

func TestFingerprintChangesWithTheFacts(t *testing.T) {

	base := map[string]string{"os": "linux", "arch": "arm64"}

	cases := map[string]map[string]string{
		"a changed value": {"os": "linux", "arch": "amd64"},
		"an added fact":   {"os": "linux", "arch": "arm64", "role": "web"},
		"a removed fact":  {"os": "linux"},
		"a renamed key":   {"os": "linux", "architecture": "arm64"},
	}

	for name, facts := range cases {
		if FactsFingerprint(facts) == FactsFingerprint(base) {
			t.Errorf("%s did not change the fingerprint", name)
		}
	}
}

func TestFingerprintSeparatesKeysFromValues(t *testing.T) {

	// Without separators between key and value these two hash the same byte
	// stream, and a host renaming a fact would report as unchanged.
	if FactsFingerprint(map[string]string{"a": "bc"}) == FactsFingerprint(map[string]string{"ab": "c"}) {
		t.Error(`{"a":"bc"} and {"ab":"c"} share a fingerprint`)
	}

	// And the value separator must not be forgeable from a value's own content.
	if FactsFingerprint(map[string]string{"a": "b", "c": "d"}) == FactsFingerprint(map[string]string{"a": "b\x1ec\x00d"}) {
		t.Error("a value containing the separators forged a second fact")
	}
}

func TestFingerprintHandlesTheEmptyCases(t *testing.T) {

	// An agent reporting no facts is legitimate (a host whose probes all
	// failed), and must produce a fingerprint the controlplane can compare
	// rather than an empty string that matches everything.
	empty := FactsFingerprint(map[string]string{})
	if empty == "" {
		t.Fatal("empty facts produced no fingerprint")
	}
	if FactsFingerprint(nil) != empty {
		t.Error("nil and empty facts disagree, so a fresh agent looks changed")
	}
	if FactsFingerprint(map[string]string{"os": "linux"}) == empty {
		t.Error("a populated fact set matched the empty fingerprint")
	}
}

func TestFingerprintLength(t *testing.T) {

	// Fixed width, because it rides every heartbeat: 32 hex characters is 128
	// bits of SHA-256, and the field's cost is part of the point.
	if got := len(FactsFingerprint(map[string]string{"os": "linux"})); got != 32 {
		t.Errorf("fingerprint length = %d, want 32", got)
	}
}
