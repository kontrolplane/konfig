package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// fakeRequester stands in for the message bus so the fetch path is testable
// without a live NATS server. It records how many fetches it served.
type fakeRequester struct {
	reply *types.ArtifactReply
	err   error
	calls int
}

func (f *fakeRequester) RequestArtifact(_ *types.ArtifactRequest, _ time.Duration) (*types.ArtifactReply, error) {
	f.calls++
	return f.reply, f.err
}

func sha256hex(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

// A cache hit is served from disk without touching the requester, so an
// unchanged converge fetches nothing.
func TestFileSourceCacheHit(t *testing.T) {

	dir := t.TempDir()
	content := []byte("welcome\n")
	hash := sha256hex(content)

	if err := os.WriteFile(filepath.Join(dir, hash), content, 0o600); err != nil {
		t.Fatal(err)
	}

	req := &fakeRequester{}
	fs := &fileSource{requester: req, cacheDir: dir}

	got, err := fs.content(hash)
	if err != nil {
		t.Fatalf("cache hit failed: %v", err)
	}
	if string(got) != string(content) {
		t.Fatalf("got %q, want %q", got, content)
	}
	if req.calls != 0 {
		t.Fatalf("cache hit should not fetch, but requester was called %d times", req.calls)
	}
}

// A first fetch caches the content; the second read is a cache hit that does not
// fetch again — the "unchanged converge transfers nothing" guarantee.
func TestFileSourceFetchThenCache(t *testing.T) {

	dir := t.TempDir()
	content := []byte("configured value\n")
	hash := sha256hex(content)

	req := &fakeRequester{reply: &types.ArtifactReply{Content: content}}
	fs := &fileSource{requester: req, cacheDir: dir}

	for i := 0; i < 3; i++ {
		got, err := fs.content(hash)
		if err != nil {
			t.Fatalf("content() call %d failed: %v", i, err)
		}
		if string(got) != string(content) {
			t.Fatalf("call %d: got %q, want %q", i, got, content)
		}
	}

	if req.calls != 1 {
		t.Fatalf("expected exactly one fetch across three reads, got %d", req.calls)
	}
	if _, err := os.Stat(filepath.Join(dir, hash)); err != nil {
		t.Fatalf("content was not cached: %v", err)
	}
}

// An error reply from the controlplane surfaces as an error, not empty content.
func TestFileSourceFetchError(t *testing.T) {

	req := &fakeRequester{reply: &types.ArtifactReply{Error: "unauthorized"}}
	fs := &fileSource{requester: req, cacheDir: t.TempDir()}

	if _, err := fs.content(sha256hex([]byte("x"))); err == nil {
		t.Fatal("expected error for an error reply")
	}
}

// Content that does not hash to the requested value is rejected (tamper/mixup
// protection), and nothing is cached.
func TestFileSourceHashMismatch(t *testing.T) {

	dir := t.TempDir()
	req := &fakeRequester{reply: &types.ArtifactReply{Content: []byte("tampered")}}
	fs := &fileSource{requester: req, cacheDir: dir}

	hash := sha256hex([]byte("original"))
	if _, err := fs.content(hash); err == nil {
		t.Fatal("expected hash-verification failure")
	}
	if _, err := os.Stat(filepath.Join(dir, hash)); !os.IsNotExist(err) {
		t.Fatal("mismatched content must not be cached")
	}
}

// resolveFileSource is a no-op for content the controlplane already inlined.
func TestResolveFileSourceInlined(t *testing.T) {

	file := types.File{Name: "motd", Content: "inlined"}
	if err := resolveFileSource(&file); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if file.Content != "inlined" {
		t.Fatalf("content changed: %q", file.Content)
	}
}
