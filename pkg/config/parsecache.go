package config

import (
	"crypto/sha256"
	"sync"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclparse"
	"github.com/zclconf/go-cty/cty"
)

// parsedDocument is a document's syntax tree and the references scanned from it:
// everything about a document that does not depend on which host it is being
// rendered for.
type parsedDocument struct {
	body       hcl.Body
	references map[string]cty.Value
	diagnostic error
}

// documentCache memoises the host-independent half of a render, keyed by the
// document's content.
//
// Rendering a fleet re-parsed the same bytes once per host, twice over. The
// controlplane loops profiles per agent and calls Parse for each match, and Parse
// ran a complete hclparse.ParseHCL purely to collect block labels and then handed
// the identical bytes to hclsimple.Decode, which parsed them again. Neither
// syntax parse depends on the host - only the evaluation does - so for a thousand
// hosts across seven profiles that is fourteen thousand full parses of seven
// distinct documents, measured at 1.69ms and 2.14MB each: roughly twelve seconds
// of CPU and fifteen gigabytes allocated per drift sweep, for seven answers.
//
// Keyed by a sha256 of the content rather than by profile id or name. A
// content-addressed key cannot go stale: an edited document is a different key,
// so there is no invalidation to get wrong and no coupling to the config cache's
// lifetime. The existing configCache one layer up caches the database rows -
// the *inputs* - which removes round trips and no CPU at all; this is the half
// that was expensive.
//
// Unbounded, deliberately. The keys are an organisation's config documents,
// which are bounded by what its repository holds and turn over only when somebody
// commits; an LRU here would evict the entries a sweep is about to ask for again.
var documentCache sync.Map

// parseDocument returns the document's parsed body and its references, parsing
// it at most once per distinct content.
//
// A parse failure is cached too. A broken document is broken for every host, and
// re-parsing it per host to rediscover that is the same waste with a worse
// outcome attached.
func parseDocument(data []byte) parsedDocument {

	key := sha256.Sum256(data)

	if cached, ok := documentCache.Load(key); ok {
		return cached.(parsedDocument)
	}

	parsed := parsedDocument{}

	file, diagnostics := hclparse.NewParser().ParseHCL(data, "config.hcl")
	switch {
	case diagnostics.HasErrors():
		parsed.diagnostic = diagnostics
	case file == nil:
		parsed.diagnostic = hcl.Diagnostics{{
			Severity: hcl.DiagError,
			Summary:  "config.hcl could not be parsed",
		}}
	default:
		parsed.body = file.Body
		parsed.references = referencesFromBody(file.Body, resourceKinds,
			func(kind, name string) string { return kind + "." + name })
	}

	// LoadOrStore rather than Store, so two goroutines racing on the same
	// document share one result instead of one silently replacing the other's.
	actual, _ := documentCache.LoadOrStore(key, parsed)
	return actual.(parsedDocument)
}
