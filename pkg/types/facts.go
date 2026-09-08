package types

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"sort"
)

// FactsFingerprint is a stable hash of an agent's fact map.
//
// It exists so a heartbeat can say "my facts are what you already have" without
// carrying them. Facts ride every heartbeat - six times a minute, per agent -
// and they almost never change: a kernel release does not move without a reboot,
// and a reboot restarts the agent. The controlplane was reading the row and then
// rewriting the whole facts jsonb on every one of those beats, having already
// compared the two and found them equal. At a thousand agents that is ~5,200
// selects and ~5,200 upserts a minute, each producing a new row version of a
// column nothing changed, with the autovacuum churn that implies.
//
// Both sides must agree byte for byte, which is why this lives in types rather
// than in either of them: the agent hashes what it collected, the controlplane
// hashes what it stored, and a mismatch has to mean the facts differ rather than
// that two implementations disagreed about ordering.
//
// Keys are sorted because Go's map iteration order is deliberately random, so
// hashing in iteration order would produce a different fingerprint for the same
// facts on every call - and the controlplane would then rewrite the row on every
// beat, which is the cost this exists to remove.
//
// Each key and value is length-prefixed rather than delimited. Delimiters were
// tried first and are wrong: with a 0x00 between key and value and a 0x1e
// between pairs, {"a":"b","c":"d"} and {"a":"b\x1ec\x00d"} serialise to the same
// bytes, so one fact carrying those two characters forges another and a genuine
// change reports as unchanged. Nothing sanitises a fact value - they arrive from
// the environment, a facts file, and facts.d executables - so the encoding has
// to be unambiguous for arbitrary content rather than for content we hope is
// well behaved. A length prefix is: no value can be read as a boundary.
func FactsFingerprint(facts map[string]string) string {

	keys := make([]string, 0, len(facts))
	for key := range facts {
		keys = append(keys, key)
	}
	sort.Strings(keys)

	digest := sha256.New()
	var size [8]byte
	write := func(field string) {
		binary.BigEndian.PutUint64(size[:], uint64(len(field)))
		digest.Write(size[:])
		digest.Write([]byte(field))
	}
	for _, key := range keys {
		write(key)
		write(facts[key])
	}

	// Half of SHA-256. 128 bits is far past what a fact set needs to avoid a
	// collision, and it halves what the field costs on every heartbeat.
	return hex.EncodeToString(digest.Sum(nil))[:32]
}
