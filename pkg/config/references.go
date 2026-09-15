package config

import (
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclparse"
	"github.com/hashicorp/hcl/v2/hclsyntax"
	"github.com/zclconf/go-cty/cty"
)

// Objects can be named directly rather than quoted, the way an infrastructure
// tool refers to what it declares:
//
//	schedule "weekly-rollout" {
//	  orchestration = orchestration.rolling-deploy   # not "rolling-deploy"
//	}
//
//	service "nftables" {
//	  require = [package.nftables, file.nftables_ruleset]
//	}
//
// Both are the same thing underneath: a reference evaluates to the string the
// quoted form would have held, so nothing downstream changes and every existing
// document keeps working. What it buys is that a typo is a parse error naming
// the unknown object, instead of a dangling name discovered at converge.
//
// A name that is not a bare identifier (a mount is labelled by its path) is
// reachable with index syntax: `require = [mount["/srv/backups"]]`.
//
// Note the two naming styles above, which are the convention rather than a
// requirement: a name konfig owns takes underscores (`file.nftables_ruleset`),
// and a name the host owns keeps the host's spelling (`package.nftables`, and
// `ca-certificates` where that is what the system calls it). HCL identifiers
// allow dashes, so both resolve; `konfig validate` warns on a dashed
// konfig-owned name and says nothing about the rest.

// resourceKinds are the block types a document declares. The names match the
// ones a requisite id uses, which is what makes `package.nftables` resolve to
// "package.nftables".
//
// Read from the registry rather than written out again, so a kind that exists
// cannot be un-referenceable: a name missing here parsed as an unknown variable
// and failed the document with HCL's error rather than konfig's, which pointed
// an author at the reference instead of at the gap. `beacon` is appended because
// it is declarable and referenceable but is not a resource, so it is not
// registered.
var resourceKinds = append(types.KindNames(), "beacon")

// manifestKinds are the block types konfig.hcl declares.
var manifestKinds = []string{
	"profile", "value", "module", "reactor", "orchestration", "schedule", "ssh_host",
}

// documentReferences maps every resource a document declares to its requisite
// id, so `package.nftables` evaluates to "package.nftables".
func documentReferences(data []byte) map[string]cty.Value {
	return references(data, resourceKinds, func(kind, name string) string { return kind + "." + name })
}

// manifestReferences maps every object konfig.hcl declares to its own name, so
// `orchestration.rolling-deploy` evaluates to "rolling-deploy", the string the
// quoted form would have carried.
func manifestReferences(data []byte) map[string]cty.Value {
	return references(data, manifestKinds, func(_, name string) string { return name })
}

// references scans the blocks of a document without evaluating anything, and
// builds one variable per kind holding an object keyed by the declared names.
// Parsing failures yield no references: the decode that follows reports them.
func references(data []byte, kinds []string, value func(kind, name string) string) map[string]cty.Value {

	file, diagnostics := hclparse.NewParser().ParseHCL(data, "reference-scan.hcl")
	if file == nil || diagnostics.HasErrors() {
		return map[string]cty.Value{}
	}
	return referencesFromBody(file.Body, kinds, value)
}

// referencesFromBody is the scan itself, over a body somebody else parsed.
//
// Split out so the per-host render can reuse one syntax tree rather than parsing
// the same document again for every host: this half depends only on the
// document, and the evaluation that does depend on the host happens elsewhere.
func referencesFromBody(parsed hcl.Body, kinds []string, value func(kind, name string) string) map[string]cty.Value {

	body, ok := parsed.(*hclsyntax.Body)
	if !ok {
		return map[string]cty.Value{}
	}

	wanted := map[string]bool{}
	for _, kind := range kinds {
		wanted[kind] = true
	}

	named := map[string]map[string]cty.Value{}
	for _, block := range body.Blocks {
		if !wanted[block.Type] || len(block.Labels) == 0 {
			continue
		}
		name := block.Labels[0]
		if named[block.Type] == nil {
			named[block.Type] = map[string]cty.Value{}
		}
		named[block.Type][name] = cty.StringVal(value(block.Type, name))
	}

	variables := map[string]cty.Value{}
	for kind, names := range named {
		variables[kind] = cty.ObjectVal(names)
	}
	return variables
}
