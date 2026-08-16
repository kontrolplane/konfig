package config

import (
	"reflect"
	"sort"
	"strings"
)

// The declared shape of konfig's configuration format.
//
// 1.0 promises that the manifest and the resource HCL are versioned and
// additive-only until 2.0: a document that parses against this konfig parses
// against every later konfig before the next major, so a config repository is
// not something that has to be migrated on an upgrade. That promise is worth
// exactly as much as its enforcement, and a promise enforced by nobody
// remembering it is worth nothing - a field renamed in a pull request looks like
// a two-line diff and silently breaks every repository that used the old name.
//
// So the shape is derived from the structs that actually parse the format, not
// written down beside them, and it is compared against a committed snapshot. A
// **removal or a rename fails the build**, because that is the promise being
// broken. An **addition** fails too, but with a different message: additions are
// allowed, and the snapshot simply has to be regenerated so the next removal is
// still visible against it.
//
// What this cannot catch is a change in *meaning* with no change in shape - a
// field that starts defaulting differently, an `ensure` that gains a value.
// Those are judgement, and the two notes in ROADMAP.md about `enabled` and
// `archive` re-extracting are what that judgement looks like when it is
// exercised. This covers the mechanical half, which is the half that gets broken
// by accident.

// Field is one attribute or label a block accepts.
type Field struct {
	Name string `json:"name"`
	// Kind is "label", "attribute" or "block": a label is positional and
	// renaming one is as breaking as renaming an attribute.
	Kind string `json:"kind"`
	// Optional attributes may be omitted. Making a required field optional is
	// additive; making an optional field required is not, which is why the flag
	// is part of the snapshot rather than dropped as detail.
	Optional bool `json:"optional,omitempty"`
	// Fields of a nested block ("requirement", "step", "include").
	Fields []Field `json:"fields,omitempty"`
}

// Schema is the whole format: the blocks a document declares and the blocks the
// manifest declares.
type Schema struct {
	Document map[string][]Field `json:"document"`
	Manifest map[string][]Field `json:"manifest"`
}

// CurrentSchema derives the format from the structs that parse it, so the
// snapshot cannot describe a format konfig no longer accepts.
func CurrentSchema() Schema {
	return Schema{
		Document: blocksOf(reflect.TypeOf(hclRoot{})),
		Manifest: blocksOf(reflect.TypeOf(hclManifest{})),
	}
}

// blocksOf maps each block type a root struct declares to the fields it accepts.
func blocksOf(root reflect.Type) map[string][]Field {

	blocks := map[string][]Field{}

	for i := 0; i < root.NumField(); i++ {
		name, kind, _ := parseHCLTag(root.Field(i).Tag.Get("hcl"))
		if name == "" || kind != "block" {
			continue
		}
		blocks[name] = fieldsOf(elementType(root.Field(i).Type))
	}

	return blocks
}

// fieldsOf reads one block struct's accepted fields, recursing into nested
// blocks. Sorted by name so the snapshot is a description of the format rather
// than of the order someone happened to declare the struct in: reordering fields
// is not a format change and must not read as one.
func fieldsOf(block reflect.Type) []Field {

	if block.Kind() != reflect.Struct {
		return nil
	}

	fields := []Field{}
	for i := 0; i < block.NumField(); i++ {
		name, kind, optional := parseHCLTag(block.Field(i).Tag.Get("hcl"))
		if name == "" {
			continue
		}
		field := Field{Name: name, Kind: kind, Optional: optional}
		if kind == "block" {
			field.Fields = fieldsOf(elementType(block.Field(i).Type))
		}
		fields = append(fields, field)
	}

	sort.Slice(fields, func(i, j int) bool { return fields[i].Name < fields[j].Name })
	return fields
}

// parseHCLTag reads an `hcl:"name,kind"` tag. A bare `hcl:"name"` is a required
// attribute, which is hcl's own default.
func parseHCLTag(tag string) (name, kind string, optional bool) {

	if tag == "" || tag == "-" {
		return "", "", false
	}

	name, rest, found := strings.Cut(tag, ",")
	if !found {
		return name, "attribute", false
	}
	switch rest {
	case "label":
		return name, "label", false
	case "block":
		return name, "block", false
	case "optional":
		return name, "attribute", true
	case "remain", "body":
		return "", "", false
	default:
		return name, "attribute", false
	}
}

// elementType unwraps the slice and pointer a block field is usually declared as.
func elementType(t reflect.Type) reflect.Type {
	for t.Kind() == reflect.Slice || t.Kind() == reflect.Ptr {
		t = t.Elem()
	}
	return t
}
