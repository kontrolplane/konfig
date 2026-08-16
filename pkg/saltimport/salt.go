// Package saltimport translates a salt SLS tree into konfig HCL.
//
// It is a one-time translation at author time, not a runtime compatibility
// layer: nothing in the converge path learns to speak SLS. The importer's job is
// to move the ~15 resource types konfig already has - which cover the
// overwhelming majority of real state trees - and to be **loud** about
// everything else.
//
// That last part is the design. A translator that silently drops what it cannot
// read produces a config repo that looks finished and converges a fleet to
// something other than what the SLS said. So every state it cannot map becomes a
// commented stub naming the state and the file it came from, and every file is
// classified - translated, translated-with-stubs, needs-rewrite - so a team can
// size the migration before committing to it. A partial translation an operator
// finishes is useful; a quiet one is a trap.
package saltimport

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/hashicorp/hcl/v2"
	"github.com/hashicorp/hcl/v2/hclsyntax"
	"github.com/hashicorp/hcl/v2/hclwrite"
	"gopkg.in/yaml.v3"
)

// Classification is how completely a file translated.
type Classification string

const (
	// Translated: every state mapped onto a konfig resource.
	Translated Classification = "translated"
	// TranslatedWithStubs: the file converted, but some states have no konfig
	// equivalent and are left as commented stubs.
	TranslatedWithStubs Classification = "translated-with-stubs"
	// NeedsRewrite: jinja control flow, which HCL has no answer for. The file is
	// emitted as a comment block so nothing is lost, and a human rewrites it.
	NeedsRewrite Classification = "needs-rewrite"
)

// File is one SLS file's translation.
type File struct {
	// Path is the source file, relative to the tree root.
	Path  string
	Class Classification
	// HCL is the translated document. For NeedsRewrite it is the original,
	// commented, so the file is a starting point rather than a deletion.
	HCL string
	// Notes are what did not translate, in the order they were met.
	Notes []string
}

// Summary is a whole tree's translation, for sizing a migration.
type Summary struct {
	Files []File
	// Counts by classification.
	Translated int
	WithStubs  int
	NeedsWork  int
	// Resources actually produced.
	Resources int
}

// jinjaControl matches jinja that changes the shape of a document rather than a
// value in it: loops, conditionals, assignments, macros. This is the boundary -
// konfig's HCL is evaluated natively with facts and values as variables, which
// covers interpolation and nothing structural.
var jinjaControl = regexp.MustCompile(`\{%-?\s*(for|if|elif|else|endfor|endif|set|macro|endmacro|include|import|raw)\b`)

// jinjaExpression matches a `{{ ... }}` interpolation.
var jinjaExpression = regexp.MustCompile(`\{\{-?\s*(.*?)\s*-?\}\}`)

// Recognisable jinja expressions, in the forms real state trees use.
var (
	grainBracket  = regexp.MustCompile(`^grains\[['"]([^'"]+)['"]\]$`)
	grainDot      = regexp.MustCompile(`^grains\.([A-Za-z0-9_]+)$`)
	grainsGet     = regexp.MustCompile(`^salt\[['"]grains\.get['"]\]\(['"]([^'"]+)['"]\)$`)
	pillarBracket = regexp.MustCompile(`^pillar\[['"]([^'"]+)['"]\]$`)
	pillarGet     = regexp.MustCompile(`^salt\[['"]pillar\.get['"]\]\(['"]([^'"]+)['"]\)`)
)

// translateExpression converts one jinja expression into HCL interpolation.
// Returns false when it is something konfig cannot express, so the caller can
// record it rather than emit a plausible wrong value.
func translateExpression(expression string) (string, bool) {

	for _, pattern := range []*regexp.Regexp{grainBracket, grainDot, grainsGet} {
		if match := pattern.FindStringSubmatch(expression); match != nil {
			// A grain is a fact, and a fact is a bare HCL variable.
			return "${" + saltName(match[1]) + "}", true
		}
	}
	for _, pattern := range []*regexp.Regexp{pillarBracket, pillarGet} {
		if match := pattern.FindStringSubmatch(expression); match != nil {
			// Pillar is a value, reached as value.<key>.
			return "${value." + saltName(match[1]) + "}", true
		}
	}
	return "", false
}

// substituteJinja rewrites the interpolations it understands and reports the
// ones it does not, so an unreadable expression becomes a note rather than a
// silently wrong file.
func substituteJinja(content string) (string, []string) {

	notes := []string{}
	rewritten := jinjaExpression.ReplaceAllStringFunc(content, func(match string) string {
		inner := jinjaExpression.FindStringSubmatch(match)[1]
		if translated, ok := translateExpression(inner); ok {
			return translated
		}
		notes = append(notes, fmt.Sprintf("jinja expression needs a human: {{ %s }}", inner))
		// Left in place rather than blanked: a visible `{{ ... }}` in the output
		// fails `konfig validate` loudly, where an empty string would converge.
		return match
	})
	return rewritten, notes
}

// saltName converts a salt name into a konfig resource name.
//
// salt names a state by its id, and for a file state that id is conventionally
// the path - so a straight copy produces `file "/etc/nginx/nginx.conf"`, whose
// label is not an identifier and whose requisite reference
// (`watch = [file./etc/nginx/nginx.conf]`) is not parseable HCL at all. The
// translation has to *make* a name, and konfig's convention is underscores for
// the names it owns.
//
// The path itself is kept in the resource's `path` field, so nothing is lost:
// only the label changes.
func saltName(name string) string {

	name = strings.TrimPrefix(name, "/")
	name = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return r
		default:
			return '_'
		}
	}, name)

	// Collapse runs, so /etc/nginx/nginx.conf reads as etc_nginx_nginx_conf
	// rather than carrying every separator it passed through.
	for strings.Contains(name, "__") {
		name = strings.ReplaceAll(name, "__", "_")
	}
	name = strings.Trim(name, "_")

	// An identifier cannot begin with a digit; one that would gets a prefix
	// rather than being mangled into something that could collide.
	if name != "" && name[0] >= '0' && name[0] <= '9' {
		name = "n" + name
	}
	if name == "" {
		return "unnamed"
	}
	return name
}

// TranslateFile converts one SLS document.
func TranslateFile(path, content string) File {

	file := File{Path: path, Notes: []string{}}

	// Control flow first: it makes the document unparseable as YAML, and
	// pretending otherwise would produce a confident mess.
	if jinjaControl.MatchString(content) {
		file.Class = NeedsRewrite
		file.Notes = append(file.Notes,
			"jinja control flow (loops, conditionals or assignments) has no HCL equivalent; "+
				"a loop is usually a module included several times with different args")
		file.HCL = commentBlock(path, content)
		return file
	}

	substituted, notes := substituteJinja(content)
	file.Notes = append(file.Notes, notes...)

	// SLS is a mapping of state id -> {module.function: [args]}. yaml.Node keeps
	// the document's order, which is worth preserving: a state tree reads in the
	// order its author wrote it.
	var document yaml.Node
	if err := yaml.Unmarshal([]byte(substituted), &document); err != nil {
		file.Class = NeedsRewrite
		file.Notes = append(file.Notes, "could not parse as YAML: "+err.Error())
		file.HCL = commentBlock(path, content)
		return file
	}

	blocks := []string{}
	stubbed := false

	// salt:// artifacts have to be copied into the repo's files/ directory. The
	// translation references them correctly and cannot move them, so it says so:
	// `konfig validate` will otherwise report a dangling konfig:// source and the
	// reader will not know it was expected.
	for _, source := range saltSources(substituted) {
		file.Notes = append(file.Notes,
			"copy "+source+" into files/"+strings.TrimPrefix(source, "salt://")+
				" (a salt:// source becomes a konfig:// file-store artifact)")
	}

	for _, state := range topLevelStates(&document) {
		for _, call := range state.calls {
			block, ok := translateState(state.id, call)
			if !ok {
				stubbed = true
				file.Notes = append(file.Notes,
					fmt.Sprintf("%s: no konfig equivalent for %s", state.id, call.function))
				blocks = append(blocks, stubFor(state.id, call.function))
				continue
			}
			blocks = append(blocks, block)
		}
	}

	// Canonical HCL, from the package rather than from whichever caller happens
	// to remember: the translation is the product here, and output that needs
	// tidying reads as unfinished. hclwrite is a token re-spacer, so it is only
	// applied to output that parses - a needs-rewrite comment block never gets
	// here, and a translation that somehow did not parse is left as-is rather
	// than mangled.
	joined := strings.Join(blocks, "\n\n")
	if _, diagnostics := hclsyntax.ParseConfig([]byte(joined), path, hcl.Pos{Line: 1, Column: 1}); !diagnostics.HasErrors() {
		joined = string(hclwrite.Format([]byte(joined)))
	}
	file.HCL = strings.TrimRight(joined, "\n")
	switch {
	case stubbed:
		file.Class = TranslatedWithStubs
	default:
		file.Class = Translated
	}
	return file
}

// saltSourcePattern finds the salt:// artifacts a document pulls.
var saltSourcePattern = regexp.MustCompile(`salt://[^\s"']+`)

// saltSources lists the artifacts a document references, deduplicated and in a
// stable order so re-running the importer reports the same list.
func saltSources(content string) []string {

	seen := map[string]bool{}
	sources := []string{}
	for _, match := range saltSourcePattern.FindAllString(content, -1) {
		if seen[match] {
			continue
		}
		seen[match] = true
		sources = append(sources, match)
	}
	return sources
}

// commentBlock renders a file as an HCL comment, so a needs-rewrite file is a
// starting point rather than a deletion.
func commentBlock(path, content string) string {

	lines := strings.Split(strings.TrimRight(content, "\n"), "\n")
	out := &strings.Builder{}
	fmt.Fprintf(out, "# %s could not be translated automatically.\n", path)
	fmt.Fprintf(out, "# The original follows; rewrite it as konfig resources.\n#\n")
	for _, line := range lines {
		fmt.Fprintf(out, "# %s\n", line)
	}
	return out.String()
}

// stubFor renders a state konfig has no equivalent for, naming it rather than
// dropping it.
func stubFor(id, function string) string {
	return fmt.Sprintf("# TODO: %s (%s) has no konfig equivalent.\n"+
		"# konfig's escape hatch is a `command` resource with a creates/unless/only_if guard.",
		id, function)
}
