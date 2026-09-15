package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

const schemaSnapshot = "schema.json"

// The 1.0 gate's config-format promise, enforced.
//
// "the manifest and resource HCL are versioned and additive-only until 2.0" is a
// promise about what a config repository has to do on an upgrade, which is
// nothing. Nothing enforced it: renaming an HCL field is a two-line diff that
// looks like a tidy-up and silently stops every repository using the old spelling
// from parsing. konfig has already done exactly this once, to the *JSON* tags
// (`onlyif` -> `only_if`, `repo` -> `repository`), and shipped it without
// migrating either consumer.
//
// A removal or a rename fails here and is meant to. An addition fails too, with
// a different message, because a snapshot that is not regenerated stops being a
// baseline and the next removal would go unnoticed against it.
func TestConfigFormatIsAdditiveOnly(t *testing.T) {

	current := CurrentSchema()

	blob, err := os.ReadFile(filepath.Join("testdata", schemaSnapshot))
	if err != nil {
		t.Fatalf("reading the committed format snapshot: %v\n"+
			"  regenerate it with: KONFIG_UPDATE_SCHEMA=1 go test ./pkg/config -run TestUpdateSchemaSnapshot", err)
	}

	var committed Schema
	if err := json.Unmarshal(blob, &committed); err != nil {
		t.Fatalf("decoding the committed format snapshot: %v", err)
	}

	removed := []string{}
	added := []string{}

	compare := func(scope string, was, now map[string][]Field) {
		for block, fields := range was {
			currentFields, present := now[block]
			if !present {
				removed = append(removed, scope+" block "+block)
				continue
			}
			diffFields(scope+" "+block, fields, currentFields, &removed, &added)
		}
		for block := range now {
			if _, present := was[block]; !present {
				added = append(added, scope+" block "+block)
			}
		}
	}

	compare("document", committed.Document, current.Document)
	compare("manifest", committed.Manifest, current.Manifest)

	sort.Strings(removed)
	sort.Strings(added)

	if len(removed) > 0 {
		t.Errorf("the configuration format lost or renamed %d thing(s), which breaks the 1.0 promise\n"+
			"that a document parsing against this konfig parses against every konfig before 2.0:\n  %s\n\n"+
			"  a rename is a removal plus an addition. keep the old spelling accepted alongside the new one\n"+
			"  until the next major, the way types.UnmarshalStoredState does for the JSON tags.",
			len(removed), strings.Join(removed, "\n  "))
	}

	if len(added) > 0 && !t.Failed() {
		t.Errorf("the configuration format gained %d thing(s), which is allowed - the snapshot just has to\n"+
			"move with it, or it stops being a baseline and the next *removal* goes unnoticed against it:\n  %s\n\n"+
			"  regenerate: KONFIG_UPDATE_SCHEMA=1 go test ./pkg/config -run TestUpdateSchemaSnapshot",
			len(added), strings.Join(added, "\n  "))
	}
}

// diffFields walks two field lists, recursing into nested blocks. A field that
// became required is filed as a removal: a document that omitted it used to parse
// and now does not, which is the breakage the promise is about, whatever the
// field is called.
func diffFields(path string, was, now []Field, removed, added *[]string) {

	byName := map[string]Field{}
	for _, field := range now {
		byName[field.Name] = field
	}

	for _, before := range was {
		after, present := byName[before.Name]
		if !present {
			*removed = append(*removed, path+"."+before.Name)
			continue
		}
		if before.Kind != after.Kind {
			*removed = append(*removed, path+"."+before.Name+" changed from "+before.Kind+" to "+after.Kind)
			continue
		}
		if before.Optional && !after.Optional {
			*removed = append(*removed, path+"."+before.Name+" became required")
		}
		if before.Kind == "block" {
			diffFields(path+"."+before.Name, before.Fields, after.Fields, removed, added)
		}
	}

	wasNamed := map[string]bool{}
	for _, field := range was {
		wasNamed[field.Name] = true
	}
	for _, field := range now {
		if !wasNamed[field.Name] {
			*added = append(*added, path+"."+field.Name)
		}
	}
}

// TestUpdateSchemaSnapshot rewrites the snapshot, so regenerating it is one documented
// command rather than a script somebody has to find.
func TestUpdateSchemaSnapshot(t *testing.T) {

	if os.Getenv("KONFIG_UPDATE_SCHEMA") == "" && !updateRequested() {
		t.Skip("set KONFIG_UPDATE_SCHEMA=1 to rewrite the format snapshot")
	}

	blob, err := json.MarshalIndent(CurrentSchema(), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll("testdata", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join("testdata", schemaSnapshot), append(blob, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("rewrote testdata/%s", schemaSnapshot)
}

// updateRequested is unreachable through the documented route and is kept only
// so an existing habit does not break: `testing`'s flag.Parse runs inside
// M.Run, before any test body, and rejects an undeclared flag - so
// `go test ./pkg/config -run TestUpdateSchemaSnapshot -update` exits 1 with
// "flag provided but not defined: -update" and never reaches this function.
// KONFIG_UPDATE_SCHEMA=1 is the form that works, and the one the skip message
// and CONTRIBUTING.md now give.
//
// updateRequested reads the bare `-update` flag without declaring it, so it does
// not collide with a flag another test file in this package may want.
func updateRequested() bool {
	for _, arg := range os.Args {
		if arg == "-update" || arg == "--update" || arg == "-test.update" {
			return true
		}
	}
	return false
}
