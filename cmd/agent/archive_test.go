package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// buildTarGz returns a gzip-compressed tar holding the given files.
func buildTarGz(t *testing.T, files map[string]string) []byte {

	t.Helper()

	var buffer bytes.Buffer
	gz := gzip.NewWriter(&buffer)
	writer := tar.NewWriter(gz)

	for name, content := range files {
		header := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(content)), Typeflag: tar.TypeReg}
		if err := writer.WriteHeader(header); err != nil {
			t.Fatalf("write header: %v", err)
		}
		if _, err := writer.Write([]byte(content)); err != nil {
			t.Fatalf("write body: %v", err)
		}
	}

	writer.Close()
	gz.Close()
	return buffer.Bytes()
}

func TestExtractTarball(t *testing.T) {

	data := buildTarGz(t, map[string]string{"dir/hello.txt": "hi"})
	dest := t.TempDir()

	if err := extractTarball(bytes.NewReader(data), dest); err != nil {
		t.Fatalf("extract: %v", err)
	}

	content, err := os.ReadFile(filepath.Join(dest, "dir", "hello.txt"))
	if err != nil || string(content) != "hi" {
		t.Errorf("extracted content = %q (%v)", content, err)
	}
}

func TestExtractTarballRejectsTraversal(t *testing.T) {

	data := buildTarGz(t, map[string]string{"../escape.txt": "nope"})
	if err := extractTarball(bytes.NewReader(data), t.TempDir()); err == nil {
		t.Error("extract of traversal entry succeeded, want error")
	}
}

func TestApplyArchive(t *testing.T) {

	data := buildTarGz(t, map[string]string{"VERSION": "1.0"})
	sum := sha256.Sum256(data)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(data)
	}))
	defer server.Close()

	dest := t.TempDir()
	archive := types.Archive{
		Name:    "release",
		Source:  server.URL,
		Path:    dest,
		Sha256:  hex.EncodeToString(sum[:]),
		Creates: filepath.Join(dest, "VERSION"),
	}

	changed, _, err := applyArchiveResource(archive, false)
	if err != nil || !changed {
		t.Fatalf("apply: changed=%v err=%v", changed, err)
	}
	if content, _ := os.ReadFile(filepath.Join(dest, "VERSION")); string(content) != "1.0" {
		t.Errorf("VERSION = %q, want 1.0", content)
	}

	// Creates now exists, so a second converge is a no-op.
	changed, _, err = applyArchiveResource(archive, false)
	if err != nil || changed {
		t.Errorf("second apply: changed=%v err=%v, want idempotent", changed, err)
	}
}

func TestApplyArchiveShaMismatch(t *testing.T) {

	data := buildTarGz(t, map[string]string{"x": "y"})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(data)
	}))
	defer server.Close()

	archive := types.Archive{Name: "bad", Source: server.URL, Path: t.TempDir(), Sha256: "00"}
	if _, _, err := applyArchiveResource(archive, false); err == nil {
		t.Error("apply with wrong sha256 succeeded, want error")
	}
}
