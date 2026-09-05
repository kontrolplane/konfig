package types

import (
	"bytes"
	"encoding/json"
)

// Reading state written before the JSON tags were renamed.
//
// Five tags changed spelling (onlyif, rev, fstype, onchanges, repo) and nothing
// migrated the JSON already on disk. That JSON is not a cache: desired_state
// holds the per-agent manual apply layer merged into every converge, and
// dispatched_state is the baseline the partial diff compares against. Decoding
// a pre-rename row with the current struct silently drops those fields, so a
// stored command loses the guard that made it idempotent and re-runs every
// converge, a git loses its revision pin, and a mount loses its filesystem
// type. Nothing reports any of it: the resource converges, it just converges to
// something the operator did not write.
//
// A legacy key is therefore read as its current field rather than migrated in
// SQL - rewriting nested arrays of objects inside JSONB is a lot of fragile SQL
// for a one-time pass that still would not cover a restored backup, and every
// row written from here on carries the new spelling anyway. The rename is only
// accepted into an empty field, so a document carrying both spellings keeps the
// current one.
var legacyKeys = map[string]string{
	"onlyif":    "only_if",
	"rev":       "revision",
	"fstype":    "fs_type",
	"onchanges": "on_changes",
	"repo":      "repository",
}

// UnmarshalStoredState decodes a desired state read back from storage,
// accepting the pre-rename spellings of the five renamed fields.
//
// It is a function rather than an UnmarshalJSON method on DesiredState, and
// that is not a style choice. GET /agents/{id}/state answers with a struct that
// embeds DesiredState to flatten the resources beside sources and outcomes, and
// an UnmarshalJSON on an embedded type is promoted to the outer struct, where
// it swallows the whole object: written as a method, every Go consumer decoding
// that response silently loses the sibling fields. The same promotion is why
// the rewrite is not on Requisites, which every resource embeds. Being a
// function also scopes the compatibility honestly - only these two reads pay
// for it, and nothing on the wire is quietly re-interpreted.
//
// The byte scan keeps the common case, state written by this build carrying no
// legacy key at all, off the generic walk. A false positive costs a rewrite
// that changes nothing, never correctness, because the walk only ever renames
// object keys.
func UnmarshalStoredState(data []byte, state *DesiredState) error {

	if legacyKeysPresent(data) {
		rewritten, err := rewriteLegacyKeys(data)
		if err == nil {
			data = rewritten
		}
	}

	return json.Unmarshal(data, state)
}

// legacyKeysPresent reports whether any legacy spelling appears as an object
// key. The match is on the quoted name, so "rev" does not hit a revision that
// is already current and a bare word in prose does not hit at all.
func legacyKeysPresent(data []byte) bool {

	for key := range legacyKeys {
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

// renameKeys walks the decoded tree applying legacyKeys. A node carrying both
// spellings keeps the current one: it was written by a build that knew the new
// name.
func renameKeys(node any) any {

	switch value := node.(type) {
	case map[string]any:
		for legacy, current := range legacyKeys {
			old, hasLegacy := value[legacy]
			if !hasLegacy {
				continue
			}
			delete(value, legacy)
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
