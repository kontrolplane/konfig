package config

import (
	"fmt"
	"strings"
	"testing"
)

// benchDocument is a profile document of the shape a fleet actually carries:
// packages, files and services, with the per-host interpolation that makes each
// render genuinely different.
func benchDocument(blocks int) []byte {

	var document strings.Builder
	for i := range blocks {
		fmt.Fprintf(&document, "package \"p%d\" {\n  version = \"1.0.%d\"\n  ensure = \"present\"\n}\n", i, i)
		fmt.Fprintf(&document, "file \"f%d\" {\n  path = \"/etc/f%d\"\n  content = \"host ${hostname}\"\n  mode = \"0644\"\n}\n", i, i)
		fmt.Fprintf(&document, "service \"s%d\" {\n  ensure = \"running\"\n  enabled = true\n}\n", i)
	}
	return []byte(document.String())
}

// BenchmarkRenderPerHost is one profile rendered once per host, which is what a
// drift sweep does: the same document, different variables, once for every agent
// the profile matches.
//
// This is the controlplane's dominant cost and it was mostly parsing. Parse ran a
// complete HCL syntax parse purely to collect block labels, then handed the same
// bytes to a decode that parsed them again - neither of which depends on the
// host. For a thousand hosts across seven profiles that was fourteen thousand
// full parses of seven distinct documents.
//
// The hostname changes every iteration on purpose. Caching the *result* would be
// cheating and would also be wrong: most documents interpolate something
// per-host, so the evaluation genuinely has to run each time. Only the syntax
// tree and the reference scan are shared.
func BenchmarkRenderPerHost(b *testing.B) {

	document := benchDocument(20)
	vars := map[string]any{"hostname": "web-01", "role": "web"}

	if _, err := Parse(document, vars); err != nil {
		b.Fatal(err)
	}

	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		vars["hostname"] = fmt.Sprintf("web-%d", i%1000)
		if _, err := Parse(document, vars); err != nil {
			b.Fatal(err)
		}
	}
}
