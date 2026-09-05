package config

import "testing"

// TestCollectVariables checks the collected placeholders are sufficient to
// parse the document.
func TestCollectVariables(t *testing.T) {

	document := []byte(`
file "motd" {
  path    = "/etc/motd"
  content = "host ${hostname} in ${value.environment} with ${params["port"]} on ${arch}"
}

command "greet" {
  run    = "echo ${value.organisation}"
  unless = "test -f /tmp/${hostname}"
}
`)

	vars := CollectVariables(document)

	if _, ok := vars["hostname"].(string); !ok {
		t.Errorf("hostname should be a string placeholder, got %T", vars["hostname"])
	}
	if _, ok := vars["arch"].(string); !ok {
		t.Errorf("arch should be a string placeholder, got %T", vars["arch"])
	}

	value, ok := vars["value"].(map[string]string)
	if !ok {
		t.Fatalf("value should be a map, got %T", vars["value"])
	}
	if _, ok := value["environment"]; !ok {
		t.Error("value.environment missing")
	}
	if _, ok := value["organisation"]; !ok {
		t.Error("value.organisation missing")
	}

	params, ok := vars["params"].(map[string]string)
	if !ok {
		t.Fatalf("params should be a map, got %T", vars["params"])
	}
	if _, ok := params["port"]; !ok {
		t.Error("params.port missing (index syntax)")
	}

	if _, err := Parse(document, vars); err != nil {
		t.Fatalf("Parse with collected variables failed: %v", err)
	}
}

func TestCollectVariablesEmptyDocument(t *testing.T) {
	if vars := CollectVariables([]byte(`package "curl" { ensure = "present" }`)); len(vars) != 0 {
		t.Errorf("expected no variables, got %v", vars)
	}
}
