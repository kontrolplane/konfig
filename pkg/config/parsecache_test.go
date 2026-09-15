package config

import (
	"strings"
	"testing"
)

// The cache is keyed by content, so an edited document is a different key and
// there is no invalidation to get wrong.
func TestAnEditedDocumentIsNotServedFromTheCache(t *testing.T) {

	first := []byte("file \"motd\" {\n  path = \"/etc/motd\"\n  content = \"one\"\n}\n")
	second := []byte("file \"motd\" {\n  path = \"/etc/motd\"\n  content = \"two\"\n}\n")

	one, err := Parse(first, nil)
	if err != nil {
		t.Fatal(err)
	}
	two, err := Parse(second, nil)
	if err != nil {
		t.Fatal(err)
	}

	if one.Files[0].Content != "one" || two.Files[0].Content != "two" {
		t.Errorf("content = %q then %q, want one then two: a content-addressed key must not collide",
			one.Files[0].Content, two.Files[0].Content)
	}
}

// Parsing is shared across renders; evaluation is not. The same document
// rendered with different variables must produce different states, or the cache
// would be handing every host the first host's config.
func TestTheSameDocumentRendersPerHost(t *testing.T) {

	document := []byte("file \"motd\" {\n  path = \"/etc/motd\"\n  content = \"host ${hostname}\"\n}\n")

	for _, host := range []string{"web-01", "web-02", "db-01"} {
		state, err := Parse(document, map[string]any{"hostname": host})
		if err != nil {
			t.Fatal(err)
		}
		if want := "host " + host; state.Files[0].Content != want {
			t.Errorf("content = %q, want %q: the cache must share the parse and not the render",
				state.Files[0].Content, want)
		}
	}
}

// A broken document stays broken, and says why. The failure is cached alongside
// the successes - it is the same answer for every host - so the diagnostic has to
// survive being handed out more than once.
func TestABrokenDocumentReportsTheSameErrorEveryTime(t *testing.T) {

	broken := []byte("file \"motd\" {\n  path = \n")

	first, second := parseError(t, broken), parseError(t, broken)

	if first == "" {
		t.Fatal("a malformed document parsed without error")
	}
	if first != second {
		t.Errorf("errors differ between calls:\n%s\n%s", first, second)
	}
	if !strings.Contains(first, "config.hcl") {
		t.Errorf("error %q does not name the document", first)
	}
}

func parseError(t *testing.T, document []byte) string {
	t.Helper()
	_, err := Parse(document, nil)
	if err == nil {
		return ""
	}
	return err.Error()
}
