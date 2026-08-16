package storage

import (
	"sort"
	"testing"
)

// TestMigrationsEmbedded guards the embedded migration set: every file is
// present, non-empty, and lexically ordered (the order Migrate applies them),
// so a mis-numbered or empty migration fails the build's tests rather than a
// production startup.
func TestMigrationsEmbedded(t *testing.T) {

	entries, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) < 2 {
		t.Fatalf("expected at least the init and ssh_hosts migrations, got %d", len(entries))
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		content, err := migrationsFS.ReadFile("migrations/" + entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		if len(content) == 0 {
			t.Errorf("migration %s is empty", entry.Name())
		}
		names = append(names, entry.Name())
	}

	if !sort.StringsAreSorted(names) {
		t.Errorf("ReadDir should return migrations already sorted, got %v", names)
	}
	if names[0] != "0001_init.sql" {
		t.Errorf("first migration should be 0001_init.sql, got %q", names[0])
	}
}
