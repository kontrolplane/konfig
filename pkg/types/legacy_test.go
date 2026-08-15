package types

import (
	"encoding/json"
	"testing"
)

// A desired state written before the JSON tags were renamed, as `desired_state`
// and `dispatched_state` still hold it: the manual apply layer of an agent whose
// last `konfig apply` predates the rename.
const preRenameState = `{
  "files": [{"name": "motd", "path": "/etc/motd", "content": "hello\n"}],
  "commands": [{
    "name": "bootstrap",
    "run": "/opt/bootstrap.sh",
    "onlyif": "test -f /opt/ready",
    "onchanges": ["file.motd"]
  }],
  "gits": [{
    "name": "operations",
    "repo": "https://example.com/operations.git",
    "path": "/opt/operations",
    "rev": "v1.4.0"
  }],
  "mounts": [{
    "name": "/srv/backups",
    "device": "10.0.0.10:/exports/backups",
    "fstype": "nfs4",
    "ensure": "mounted"
  }]
}`

// TestUnmarshalLegacyKeys is the regression the rename needed: decoding stored
// state with the current struct used to drop these four fields silently, so a
// guarded command re-ran on every converge and a pinned git checkout floated to
// the remote's HEAD.
func TestUnmarshalLegacyKeys(t *testing.T) {

	var state DesiredState
	if err := UnmarshalStoredState([]byte(preRenameState), &state); err != nil {
		t.Fatalf("decoding pre-rename state: %v", err)
	}

	if len(state.Commands) != 1 || len(state.Gits) != 1 || len(state.Mounts) != 1 {
		t.Fatalf("resources lost entirely: %+v", state)
	}

	command := state.Commands[0]
	if command.OnlyIf != "test -f /opt/ready" {
		t.Errorf("only_if = %q, want the guard the legacy `onlyif` carried", command.OnlyIf)
	}
	if len(command.OnChanges) != 1 || command.OnChanges[0] != "file.motd" {
		t.Errorf("on_changes = %v, want the requisite the legacy `onchanges` carried", command.OnChanges)
	}
	// The embedded Requisites are the reason this is decoded at the DesiredState
	// level: an UnmarshalJSON on them would be promoted onto every resource.
	if command.Run != "/opt/bootstrap.sh" {
		t.Errorf("run = %q, want the rest of the resource to survive the rewrite", command.Run)
	}

	git := state.Gits[0]
	if git.Repository != "https://example.com/operations.git" {
		t.Errorf("repository = %q, want the legacy `repo` value", git.Repository)
	}
	if git.Revision != "v1.4.0" {
		t.Errorf("revision = %q, want the legacy `rev` value", git.Revision)
	}

	if state.Mounts[0].FsType != "nfs4" {
		t.Errorf("fs_type = %q, want the legacy `fstype` value", state.Mounts[0].FsType)
	}

	// Untouched resources still decode as they always did.
	if len(state.Files) != 1 || state.Files[0].Content != "hello\n" {
		t.Errorf("files = %+v, want the file to decode unchanged", state.Files)
	}
}

// Current state must decode identically, and without paying for the rewrite.
func TestUnmarshalCurrentKeys(t *testing.T) {

	current := `{
	  "commands": [{"name": "bootstrap", "run": "/x", "only_if": "test -f /ready", "on_changes": ["file.motd"]}],
	  "gits": [{"name": "ops", "repository": "https://example.com/ops.git", "path": "/opt/ops", "revision": "main"}],
	  "mounts": [{"name": "/srv", "device": "/dev/sdb1", "fs_type": "ext4", "ensure": "mounted"}]
	}`

	if legacyKeysPresent([]byte(current)) {
		t.Error("current state should not trigger the legacy rewrite")
	}

	var state DesiredState
	if err := UnmarshalStoredState([]byte(current), &state); err != nil {
		t.Fatalf("decoding current state: %v", err)
	}
	if state.Commands[0].OnlyIf != "test -f /ready" || state.Gits[0].Revision != "main" || state.Mounts[0].FsType != "ext4" {
		t.Errorf("current keys did not decode: %+v", state)
	}
}

// A row that carries both spellings keeps the current one: it was written by a
// build that knew the new name, so the legacy key is the stale half.
func TestUnmarshalPrefersCurrentKey(t *testing.T) {

	both := `{"gits": [{"name": "ops", "repo": "old", "repository": "new", "rev": "old-rev", "revision": "new-rev"}]}`

	var state DesiredState
	if err := UnmarshalStoredState([]byte(both), &state); err != nil {
		t.Fatalf("decoding: %v", err)
	}
	if state.Gits[0].Repository != "new" || state.Gits[0].Revision != "new-rev" {
		t.Errorf("got repository=%q revision=%q, want the current spellings to win",
			state.Gits[0].Repository, state.Gits[0].Revision)
	}
}

// The scan that decides whether to rewrite must catch every legacy key and stay
// off everything else. It looks for the *quoted* name, which turns out to be
// tighter than "cheap heuristic": a file's content cannot trip it, because JSON
// escapes the quotes inside a string, so the bytes `"rev"` only ever occur where
// one is a real object key.
func TestLegacyKeysPresent(t *testing.T) {

	cases := map[string]bool{
		`{"commands": [{"onlyif": "x"}]}`:                          true,
		`{"gits": [{"rev": "main"}]}`:                              true,
		`{"mounts": [{"fstype": "ext4"}]}`:                         true,
		`{"commands": [{"onchanges": ["file.a"]}]}`:                true,
		`{"gits": [{"repo": "x"}]}`:                                true,
		`{"gits": [{"revision": "main"}]}`:                         false, // not a legacy `rev`
		`{"files": [{"content": "please rev the engine\n"}]}`:      false, // prose, unquoted
		`{"files": [{"content": "the word \"rev\" in a file\n"}]}`: false, // quoted in content, but escaped by JSON
		`{"files": []}`: false,
	}

	for document, want := range cases {
		if got := legacyKeysPresent([]byte(document)); got != want {
			t.Errorf("legacyKeysPresent(%s) = %v, want %v", document, got, want)
		}
	}
}

// The rewrite must survive the shapes the walk can meet: nested objects, arrays
// of objects, nulls, and a beacon's numeric fields.
func TestRewriteLegacyKeysShapes(t *testing.T) {

	document := `{
	  "commands": [{"name": "a", "onlyif": "x"}, {"name": "b", "unless": "y"}],
	  "beacons": [{"name": "disk", "type": "disk", "mount_point": "/", "threshold": 85, "interval": 300}],
	  "files": [{"name": "f", "path": "/p", "content": null}]
	}`

	var state DesiredState
	if err := UnmarshalStoredState([]byte(document), &state); err != nil {
		t.Fatalf("decoding: %v", err)
	}
	if state.Commands[0].OnlyIf != "x" || state.Commands[1].Unless != "y" {
		t.Errorf("commands = %+v", state.Commands)
	}
	if len(state.Beacons) != 1 || state.Beacons[0].Threshold != 85 || state.Beacons[0].Interval != 300 {
		t.Errorf("beacons lost their numbers through the rewrite: %+v", state.Beacons)
	}
	if len(state.Files) != 1 || state.Files[0].Content != "" {
		t.Errorf("files = %+v, want a null content to decode as empty", state.Files)
	}
}

// Round-tripping must be stable: what the controlplane writes today decodes to
// the same state, so the compat path cannot introduce drift of its own.
func TestMarshalRoundTrip(t *testing.T) {

	original := DesiredState{
		Commands: []Command{{Name: "bootstrap", Run: "/x", OnlyIf: "test -f /ready", Requisites: Requisites{OnChanges: []string{"file.motd"}}}},
		Gits:     []Git{{Name: "ops", Repository: "https://example.com/ops.git", Path: "/opt/ops", Revision: "v1"}},
		Mounts:   []Mount{{Name: "/srv", Device: "/dev/sdb1", FsType: "ext4", Ensure: "mounted"}},
	}

	data, err := json.Marshal(original)
	if err != nil {
		t.Fatalf("marshalling: %v", err)
	}
	if legacyKeysPresent(data) {
		t.Errorf("state written today still carries a legacy key: %s", data)
	}

	var decoded DesiredState
	if err := UnmarshalStoredState(data, &decoded); err != nil {
		t.Fatalf("decoding: %v", err)
	}
	if decoded.Commands[0].OnlyIf != original.Commands[0].OnlyIf ||
		decoded.Gits[0].Repository != original.Gits[0].Repository ||
		decoded.Gits[0].Revision != original.Gits[0].Revision ||
		decoded.Mounts[0].FsType != original.Mounts[0].FsType ||
		len(decoded.Commands[0].OnChanges) != 1 {
		t.Errorf("round trip changed the state: %+v", decoded)
	}
}

// TestEmbeddedDecodeKeepsSiblings is the reason UnmarshalStoredState is a function.
// `GET /agents/{id}/state` embeds DesiredState to flatten the resources beside
// `sources` and `outcomes`; an UnmarshalJSON method on DesiredState is promoted to
// that struct and swallows the whole object, so the siblings decode as empty.
func TestEmbeddedDecodeKeepsSiblings(t *testing.T) {

	response := `{
	  "files": [{"name": "motd", "path": "/etc/motd", "content": "hi\n"}],
	  "sources": {"file.motd": {"origin": "manual"}},
	  "outcomes": {"file.motd": "unchanged"}
	}`

	var body struct {
		DesiredState
		Sources  map[string]ResourceSource `json:"sources"`
		Outcomes map[string]string         `json:"outcomes"`
	}
	if err := json.Unmarshal([]byte(response), &body); err != nil {
		t.Fatalf("decoding: %v", err)
	}

	if len(body.Files) != 1 {
		t.Errorf("files = %+v, want the embedded resources", body.Files)
	}
	if body.Sources["file.motd"].Origin != "manual" {
		t.Errorf("sources = %+v, want the sibling field to survive the embedded decode", body.Sources)
	}
	if body.Outcomes["file.motd"] != "unchanged" {
		t.Errorf("outcomes = %+v, want the sibling field to survive the embedded decode", body.Outcomes)
	}
}
