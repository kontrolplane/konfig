package variables

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// ServerServiceConfiguration is a struct of tags nothing reads.
//
// That is the whole reason for this file. The `env` and `envDefault` tags look
// like a declaration - they are the spelling an env-parsing library uses, and
// they are how every reader of this package learns what the deployment's
// environment is - but no parser is wired up: loadAuthConfig in
// internal/controlplane/main.go reads each variable by hand with os.Getenv and
// applies each default by hand beside it. The tags are documentation that the
// compiler cannot check and that no test checked either.
//
// So the ways this drifts are all silent. A field added here with an `env` tag
// and not added to the loader is permanently the zero value: BASIC_AUTH_PASSWORD
// set in the deployment's environment and ignored by the process reads, from the
// operator's side, as a password that does not work. A default changed here and
// not in the loader means the struct documents one fallback and the process uses
// another, which is worst for exactly the fields whose default is load-bearing -
// GITHUB_CALLBACK_URL has to match what is registered with GitHub, and a
// mismatch is an OAuth failure nobody can debug from the code, because the code
// says the right thing.
//
// These tests therefore read the loader's source. That is unusual, and it is the
// cheaper half of a real fix: wiring an actual env parser would delete
// loadAuthConfig and make the tags true by construction. Until then this is what
// makes them true.

var (
	// loaderFunction isolates loadAuthConfig's body, so a GITHUB_CLIENT_ID read
	// somewhere else in a 3000-line file does not count as this struct's field
	// being loaded.
	loaderFunction = regexp.MustCompile(`(?s)func loadAuthConfig\(\).*?\n}\n`)

	// getenvCall matches an environment read by name.
	getenvCall = regexp.MustCompile(`os\.Getenv\("([A-Z0-9_]+)"\)`)

	// envName is the shape an environment variable is spelled in: upper case,
	// digits and underscores, never starting with a digit.
	envName = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)
)

// loaderBody returns the source of loadAuthConfig, which is the only thing that
// turns these tags into values.
func loaderBody(t *testing.T) string {
	t.Helper()

	source, err := os.ReadFile(filepath.Join("..", "..", "internal", "controlplane", "main.go"))
	if err != nil {
		t.Fatalf("reading the controlplane source: %v", err)
	}

	body := loaderFunction.FindString(string(source))
	if body == "" {
		t.Fatal("internal/controlplane/main.go no longer declares loadAuthConfig; " +
			"if the configuration is loaded somewhere else now, point this test at it - " +
			"or delete it, if the env tags are finally parsed rather than mirrored by hand")
	}
	return body
}

// fields walks the configuration struct, returning each field beside its tags.
func fields() []reflect.StructField {

	structType := reflect.TypeOf(ServerServiceConfiguration{})

	out := make([]reflect.StructField, 0, structType.NumField())
	for i := range structType.NumField() {
		out = append(out, structType.Field(i))
	}
	return out
}

// Every field must carry an env tag, and no two may claim the same variable:
// two fields reading one variable is either a copy-paste that leaves one of them
// unloadable or a rename that only got half applied.
func TestEveryFieldDeclaresItsOwnVariable(t *testing.T) {

	claimed := map[string]string{}

	for _, field := range fields() {
		name := field.Tag.Get("env")

		if name == "" {
			t.Errorf("%s carries no env tag, so nothing says which variable configures it",
				field.Name)
			continue
		}
		if !envName.MatchString(name) {
			t.Errorf("%s reads %q, which is not an environment variable name", field.Name, name)
		}
		if owner, taken := claimed[name]; taken {
			t.Errorf("%s and %s both claim %s", owner, field.Name, name)
			continue
		}
		claimed[name] = field.Name
	}
}

// The tags and the loader must name the same variables in both directions. A tag
// the loader does not read is a field that is always zero however the deployment
// is configured; a variable the loader reads that no tag declares is
// configuration nobody can discover from this struct, which is the only place
// anyone looks.
func TestEveryVariableIsBothDeclaredAndLoaded(t *testing.T) {

	body := loaderBody(t)

	loaded := map[string]bool{}
	for _, match := range getenvCall.FindAllStringSubmatch(body, -1) {
		loaded[match[1]] = true
	}

	declared := map[string]bool{}
	for _, field := range fields() {
		name := field.Tag.Get("env")
		if name == "" {
			continue
		}
		declared[name] = true

		if !loaded[name] {
			t.Errorf("%s declares %s, and loadAuthConfig never reads it: the field is the zero "+
				"value no matter what the deployment sets, and nothing reports that",
				field.Name, name)
		}
	}

	for name := range loaded {
		if !declared[name] {
			t.Errorf("loadAuthConfig reads %s, which no field declares: configuration that "+
				"cannot be found from the type that describes the configuration", name)
		}
	}
}

// A declared default must be the default the loader actually applies, and must
// be a value the field can hold. The second half is the cheap one and catches a
// real class of typo (`envDefault:"72h"` on an int), but the first is the one
// that matters: the struct is what an operator reads to learn what happens when
// they leave a variable unset.
func TestDeclaredDefaultsAreTheDefaultsApplied(t *testing.T) {

	body := loaderBody(t)

	for _, field := range fields() {
		fallback, declared := field.Tag.Lookup("envDefault")
		if !declared {
			continue
		}

		t.Run(field.Tag.Get("env"), func(t *testing.T) {

			switch field.Type.Kind() {
			case reflect.String:
				if !strings.Contains(body, strconv.Quote(fallback)) {
					t.Errorf("declares a default of %q, which loadAuthConfig does not apply: "+
						"the struct documents one fallback and the process uses another",
						fallback)
				}

			case reflect.Int, reflect.Int64:
				parsed, err := strconv.ParseInt(fallback, 10, 64)
				if err != nil {
					t.Fatalf("declares a default of %q, which is not a %s", fallback, field.Type)
				}
				if !strings.Contains(body, "= "+fallback) {
					t.Errorf("declares a default of %d, which loadAuthConfig does not apply", parsed)
				}

			case reflect.Bool:
				if _, err := strconv.ParseBool(fallback); err != nil {
					t.Errorf("declares a default of %q, which is not a bool", fallback)
				}

			default:
				t.Errorf("has a default but a %s kind, which nothing here knows how to check",
					field.Type.Kind())
			}
		})
	}
}

// The inverse of the above: a field with no declared default must be one the
// loader leaves at its zero value. A default applied in code and not written
// here is the same drift seen from the other side, and it hides the fields that
// are genuinely optional - the ones where unset means a feature is off, which is
// a thing the struct's comments go out of their way to say.
func TestEveryFieldWithoutADefaultIsLoadedBare(t *testing.T) {

	body := loaderBody(t)

	for _, field := range fields() {
		if _, declared := field.Tag.Lookup("envDefault"); declared {
			continue
		}
		name := field.Tag.Get("env")
		if name == "" {
			continue
		}

		// a bare read is the whole assignment: `Field: os.Getenv("NAME"),`. a
		// field the loader post-processes (parsing an int, applying a fallback)
		// is assigned from a local instead, which is what this notices.
		if strings.Contains(body, `os.Getenv("`+name+`")`) {
			continue
		}
		t.Errorf("%s declares no default, and loadAuthConfig does not read %s directly: "+
			"if the loader applies a fallback, say so in an envDefault tag", field.Name, name)
	}
}

// The secrets in here must never gain a default. A signing key or a client
// secret that falls back to a literal is a credential compiled into every
// deployment that forgets to set it - and checkAuthConfig refuses an empty
// JWT_SIGNING_TOKEN precisely so that forgetting it is loud, which a default
// would silently undo.
func TestNoCredentialCarriesADefault(t *testing.T) {

	for _, field := range fields() {
		name := field.Tag.Get("env")

		secret := strings.Contains(name, "TOKEN") ||
			strings.Contains(name, "SECRET") ||
			strings.Contains(name, "PASSWORD") ||
			strings.Contains(name, "PRIVATE_KEY")

		// JWT_TOKEN_EXPIRY is a duration that happens to be spelled with TOKEN.
		if field.Type.Kind() != reflect.String {
			continue
		}

		if fallback, declared := field.Tag.Lookup("envDefault"); secret && declared {
			t.Errorf("%s (%s) defaults to %q: a credential with a fallback is the same "+
				"credential on every deployment that forgot to set one",
				field.Name, name, fallback)
		}
	}
}
