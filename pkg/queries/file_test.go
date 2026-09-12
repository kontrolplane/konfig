package queries

import (
	"bytes"
	"testing"
)

// The file store is what a `file` resource's content comes from: the
// controlplane inlines the body at dispatch, and the agent writes it to a real
// path on a real host. A read that returns the wrong organisation's artifact
// writes another tenant's file onto this tenant's machine, which is the worst
// outcome any query in this package can produce.

// Content is a BYTEA column, and the two reads differ deliberately: the list is
// metadata only, so a page listing a hundred artifacts does not pull a hundred
// bodies out of the database. That means "content is nil" is correct for one
// read and a bug in the other, and only a test that checks both can tell.
func TestFileRoundTripAndListOmitsContent(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_file_test")

	content := []byte("hello\x00world")
	id, err := PutFile(t.Context(), db, PutFileParams{
		OrganisationId: mine, Name: "motd", Hash: "sha256:abc", Size: int64(len(content)), Content: content,
	})
	if err != nil {
		t.Fatal(err)
	}

	artifact, err := GetFileByName(t.Context(), db, mine, "motd")
	if err != nil {
		t.Fatal(err)
	}
	if artifact.Id != id || artifact.Hash != "sha256:abc" || artifact.Size != int64(len(content)) {
		t.Errorf("artifact = %+v, want the one that was stored", artifact)
	}
	if !bytes.Equal(artifact.Content, content) {
		t.Errorf("content = %q, want %q: a byte that does not survive is a byte written wrong on a host", artifact.Content, content)
	}

	byHash, err := GetFileByHash(t.Context(), db, mine, "sha256:abc")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(byHash.Content, content) {
		t.Error("the content-addressed fetch the agent uses returned a different body")
	}

	files, err := ListFiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 {
		t.Fatalf("listed %d files, want 1", len(files))
	}
	if files[0].Content != nil {
		t.Error("the list read pulled the body out of the database: a page of artifacts would carry every one of them")
	}
	if files[0].Size != int64(len(content)) || files[0].Hash != "sha256:abc" {
		t.Errorf("the metadata read lost fields: %+v", files[0])
	}
}

// An empty file is a real thing to declare, and its content column is NOT NULL.
// Storing it has to work and reading it back has to say "empty", not "missing".
func TestFileCanBeEmpty(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_file_empty_content_test")

	if _, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: mine, Name: "placeholder", Hash: "h", Size: 0, Content: []byte{}}); err != nil {
		t.Fatal(err)
	}

	artifact, err := GetFileByName(t.Context(), db, mine, "placeholder")
	if err != nil {
		t.Fatal(err)
	}
	if artifact.Size != 0 || len(artifact.Content) != 0 {
		t.Errorf("an empty artifact came back as %+v", artifact)
	}
}

// Put is a replace, keyed on (organisation, name), which is what makes a git
// sync idempotent: the same file synced twice is one row, and an edited file
// replaces the body rather than adding a second row nothing can choose between.
func TestPutFileReplacesByName(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_file_replace_test")

	first, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: mine, Name: "motd", Hash: "h1", Size: 3, Content: []byte("old")})
	if err != nil {
		t.Fatal(err)
	}
	second, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: mine, Name: "motd", Hash: "h2", Size: 3, Content: []byte("new")})
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Errorf("the replace created a second row (%s then %s): a `file` resource could no longer name one artifact", first, second)
	}

	artifact, err := GetFileByName(t.Context(), db, mine, "motd")
	if err != nil {
		t.Fatal(err)
	}
	if string(artifact.Content) != "new" || artifact.Hash != "h2" {
		t.Errorf("artifact = %+v, want the replacement", artifact)
	}

	files, err := ListFiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 {
		t.Errorf("listed %d files after a replace, want 1", len(files))
	}
}

// Both reads are scoped, and the hash read especially: it is the one the agent
// calls, over a name it derived from a hash it was given, so an unscoped lookup
// would serve any tenant's artifact to any tenant's host.
func TestFileReadsAreScopedToTheirOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_file_scope_test")

	if _, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: mine, Name: "motd", Hash: "shared-hash", Size: 4, Content: []byte("ours")}); err != nil {
		t.Fatal(err)
	}
	if _, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: theirs, Name: "motd", Hash: "shared-hash", Size: 6, Content: []byte("theirs")}); err != nil {
		t.Fatalf("two organisations cannot both hold a file called motd: %v", err)
	}

	artifact, err := GetFileByName(t.Context(), db, mine, "motd")
	if err != nil {
		t.Fatal(err)
	}
	if string(artifact.Content) != "ours" {
		t.Errorf("the name read returned %q, which is another organisation's artifact", artifact.Content)
	}

	// Identical content in two tenants is the normal case - the same base
	// configuration - so the hash cannot be the only thing the fetch resolves on.
	byHash, err := GetFileByHash(t.Context(), db, mine, "shared-hash")
	if err != nil {
		t.Fatal(err)
	}
	if string(byHash.Content) != "ours" {
		t.Errorf("the agent's content-addressed fetch returned %q, another organisation's artifact", byHash.Content)
	}

	files, err := ListFiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 || files[0].OrganisationId != mine {
		t.Errorf("listed %+v, want only this organisation's artifact", files)
	}

	// A delete names an artifact by (organisation, name), and both tenants hold
	// one called motd: deleting theirs must leave ours exactly where it was.
	if err := DeleteFile(t.Context(), db, theirs, "motd"); err != nil {
		t.Fatal(err)
	}
	if _, err := GetFileByName(t.Context(), db, mine, "motd"); err != nil {
		t.Errorf("this organisation's artifact went with another organisation's delete: %v", err)
	}
}

// Missing reads and a missing delete each report an error naming what was asked
// for. A delete that reported success for a row it did not touch would let a
// sync claim it pruned a file that is still being dispatched to hosts.
func TestFileNotFoundIsReported(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_file_missing_test")

	if _, err := GetFileByName(t.Context(), db, mine, "absent"); err == nil {
		t.Error("a file that was never stored still reads")
	}
	if _, err := GetFileByHash(t.Context(), db, mine, "no-such-hash"); err == nil {
		t.Error("an unknown hash resolved to an artifact")
	}
	if err := DeleteFile(t.Context(), db, mine, "absent"); err == nil {
		t.Error("deleting a file that is not there reported success")
	}
}

// Ordered by name, and empty rather than nil on a fresh organisation.
func TestListFilesOrdersByNameAndNeverReturnsNil(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_file_list_test")

	files, err := ListFiles(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if files == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null and the console iterates it")
	}
	if len(files) != 0 {
		t.Fatalf("a fresh organisation holds %d files", len(files))
	}

	for _, name := range []string{"zulu.conf", "alpha.conf", "mike.conf"} {
		if _, err := PutFile(t.Context(), db, PutFileParams{OrganisationId: mine, Name: name, Hash: name, Size: 1, Content: []byte("x")}); err != nil {
			t.Fatal(err)
		}
	}

	if files, err = ListFiles(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(files) != 3 {
		t.Fatalf("listed %d files, want 3", len(files))
	}
	if files[0].Name != "alpha.conf" || files[2].Name != "zulu.conf" {
		t.Errorf("order = %s, %s, %s; want them by name", files[0].Name, files[1].Name, files[2].Name)
	}
}
