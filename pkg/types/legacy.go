package types

import (
	"bytes"
	"encoding/json"
)

// Reading state written before the JSON tags were renamed.
//
// `pkg/types` renamed four tags (`onlyif` → `only_if`, `rev` → `revision`,
// `fstype` → `fs_type`, `onchanges` → `on_changes`) and one more with it (`repo`
// → `repository`), and nothing migrated the JSON already on disk. That JSON is
// not a cache: `desired_state` holds the per-agent manual `apply` layer, which is
// merged into every converge, and `dispatched_state` is the baseline the partial
// diff compares against. Decoding a pre-rename row with the current struct
// silently drops those fields, so a stored `command` loses the guard that made it
// idempotent and re-runs on every converge, a stored `git` loses its revision
// pin, and a `mount` loses its filesystem type. Nothing reports any of it: the
// resource converges, it just converges to something the operator did not write.
//
// So a legacy key is read as its current field rather than migrated in SQL.
// Rewriting nested arrays of objects inside JSONB is a lot of fragile SQL for a
// one-time pass that still would not cover a restored backup, and every row
// written from here on carries the new spelling anyway.
//
// The rename is only accepted *into an empty field*, so a document carrying both
// spellings keeps the current one.
var legacyKeys = map[string]string{
	"onlyif":    "only_if",
	"rev":       "revision",
	"fstype":    "fs_type",
	"onchanges": "on_changes",
	"repo":      "repository",
}

// UnmarshalStoredState decodes a desired state read back from storage, accepting
// the pre-rename spellings of the five renamed fields.
//
// It is a function rather than an UnmarshalJSON method on DesiredState, and that
// is not a style choice. `GET /agents/{id}/state` answers with a struct that
// *embeds* DesiredState to flatten the resources beside `sources` and `outcomes`,
// and an UnmarshalJSON on an embedded type is promoted to the outer struct, where
// it swallows the whole object: written as a method, every Go consumer decoding
// that response silently loses the sibling fields. `internal/controlplane`'s own state
// test caught it. The same promotion is why the rewrite is not on Requisites,
// which every resource embeds.
//
// Being a function also scopes the compatibility honestly: the legacy spellings
// only ever come out of `desired_state` and `dispatched_state`, so only those two
// reads pay for it, and nothing on the wire is quietly re-interpreted.
func UnmarshalStoredState(data []byte, state *DesiredState) error {

	// The common case is state written by this build, which carries no legacy key
	// at all. A byte scan for the five old names keeps that path free of the
	// generic walk below; a false positive (one of these words inside a file's
	// content) costs a rewrite that changes nothing, never correctness, because
	// the walk only ever renames object keys.
	if legacyKeysPresent(data) {
		rewritten, err := rewriteLegacyKeys(data)
		if err == nil {
			data = rewritten
		}
	}

	return json.Unmarshal(data, state)
}

func legacyKeysPresent(data []byte) bool {

	for key := range legacyKeys {
		// The quoted key, so `"rev"` does not match a `revision` that is already
		// current, and a bare word in prose does not match at all.
		if bytes.Contains(data, []byte(`"`+key+`"`)) {
			return true
		}
	}

	return false
}

// rewriteLegacyKeys renames every legacy object key in the tree to its current
// spelling, leaving a key that is already current alone.
func rewriteLegacyKeys(data []byte) ([]byte, error) {

	var tree any
	if err := json.Unmarshal(data, &tree); err != nil {
		return nil, err
	}

	return json.Marshal(renameKeys(tree))
}

func renameKeys(node any) any {

	switch value := node.(type) {
	case map[string]any:
		for legacy, current := range legacyKeys {
			old, hasLegacy := value[legacy]
			if !hasLegacy {
				continue
			}
			delete(value, legacy)
			// A row carrying both spellings keeps the current one: it was written
			// by a build that knew the new name.
			if _, hasCurrent := value[current]; !hasCurrent {
				value[current] = old
			}
		}
		for key, child := range value {
			value[key] = renameKeys(child)
		}
		return value

	case []any:
		for i, child := range value {
			value[i] = renameKeys(child)
		}
		return value

	default:
		return node
	}
}
