package config

import (
	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclparse"
	"github.com/hashicorp/hcl/v2/hclsyntax"
	"github.com/zclconf/go-cty/cty"
)

// CollectVariables scans a document for the variables it references and returns
// a placeholder set covering them, so the document can be parsed and validated
// without an agent's real facts, values, or params (konfig validate, CI on a
// config repo). Bare references (${hostname}) become empty strings; dotted or
// indexed references (${value.env}, ${params["port"]}) become map entries.
func CollectVariables(data []byte) map[string]any {

	file, _ := hclparse.NewParser().ParseHCL(data, "config.hcl")
	if file == nil {
		return map[string]any{}
	}
	body, ok := file.Body.(*hclsyntax.Body)
	if !ok {
		return map[string]any{}
	}

	vars := map[string]any{}
	collectBody(body, vars)
	return vars
}

func collectBody(body *hclsyntax.Body, vars map[string]any) {

	for _, attribute := range body.Attributes {
		for _, traversal := range attribute.Expr.Variables() {
			addTraversal(traversal, vars)
		}
	}
	for _, block := range body.Blocks {
		collectBody(block.Body, vars)
	}
}

// addTraversal records one variable reference. A second traversal step turns
// the root into a map (value.env -> value = {env: ""}); a bare root becomes an
// empty string unless a dotted reference already made it a map.
func addTraversal(traversal hcl.Traversal, vars map[string]any) {

	root := traversal.RootName()

	attribute := ""
	if len(traversal) > 1 {
		switch step := traversal[1].(type) {
		case hcl.TraverseAttr:
			attribute = step.Name
		case hcl.TraverseIndex:
			if step.Key.Type() == cty.String {
				attribute = step.Key.AsString()
			}
		}
	}

	if attribute != "" {
		nested, _ := vars[root].(map[string]string)
		if nested == nil {
			nested = map[string]string{}
		}
		nested[attribute] = ""
		vars[root] = nested
		return
	}

	if _, exists := vars[root]; !exists {
		vars[root] = ""
	}
}
