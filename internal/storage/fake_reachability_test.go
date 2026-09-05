package storage

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// The fake is for tests. Nothing that ships may construct it.
//
// This guards the thing that made memory mode a problem in the first place: not
// that an in-memory store existed, but that main() could select it, producing a
// deployment where agents and tasks were held in memory while every other query
// went to a database that was not there. Deleting the fake would have cost the
// parity tests and left `go test ./...` needing a database; naming it and
// fencing it off costs neither.
//
// Go has no test-only package, so the fence is this: no file outside a _test.go
// may name NewFake. It has to be read from the source - by the time a linker
// could tell us, the binary already contains it.
// The sources are parsed rather than grepped, so a mention in a comment or a
// string does not fail the build - this file's own doc comment names it twice -
// and a syntax error is the build's to report rather than this test's. The
// declaration itself is not a use: fake.go has to be able to declare the
// constructor the rest of the repository may not call.
func TestFakeIsNotReachableFromProduction(t *testing.T) {

	root := filepath.Join("..", "..")

	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}

		if entry.IsDir() {
			switch entry.Name() {
			case ".git", "node_modules", "bin", "dist", "vendor":
				return filepath.SkipDir
			}
			return nil
		}

		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}

		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return nil
		}

		ast.Inspect(file, func(node ast.Node) bool {

			if declaration, ok := node.(*ast.FuncDecl); ok && declaration.Name.Name == "NewFake" {
				return false
			}

			if identifier, ok := node.(*ast.Ident); ok && identifier.Name == "NewFake" {
				t.Errorf("%s is not a test and names NewFake: the in-memory store must not reach a binary", path)
			}
			return true
		})

		return nil
	})

	if err != nil {
		t.Fatal(err)
	}
}
