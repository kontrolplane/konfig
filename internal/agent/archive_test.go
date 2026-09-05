package agent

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

// TestApplyArchive extracts the archive, then converges again: creates now
// exists, so the second pass is a no-op.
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

	changed, _, err = applyArchiveResource(archive, false)
	if err != nil || changed {
		t.Errorf("second apply: changed=%v err=%v, want idempotent", changed, err)
	}
}

// The failure this guards: bumping sha256 for a new release used to be a no-op
// forever, because a populated destination looked satisfied. The host kept
// running the old binary while the converge reported "unchanged", so the fleet
// silently diverged from the declaration.
//
// Creates points at a path both releases contain, which is the shape that
// hid the bug: the guard is satisfied by the *old* extraction. The declared
// version moves on: a new tarball behind the same URL.
func TestApplyArchiveReExtractsOnVersionBump(t *testing.T) {

	versions := map[string][]byte{
		"1.0": buildTarGz(t, map[string]string{"VERSION": "1.0"}),
		"2.0": buildTarGz(t, map[string]string{"VERSION": "2.0"}),
	}

	served := versions["1.0"]
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(served)
	}))
	defer server.Close()

	digest := func(data []byte) string {
		sum := sha256.Sum256(data)
		return hex.EncodeToString(sum[:])
	}

	dest := t.TempDir()
	archive := types.Archive{
		Name:    "release",
		Source:  server.URL,
		Path:    dest,
		Sha256:  digest(versions["1.0"]),
		Creates: filepath.Join(dest, "VERSION"),
	}

	if changed, _, err := applyArchiveResource(archive, false); err != nil || !changed {
		t.Fatalf("first extract: changed=%v err=%v", changed, err)
	}
	if changed, _, err := applyArchiveResource(archive, false); err != nil || changed {
		t.Fatalf("unchanged converge: changed=%v err=%v, want idempotent", changed, err)
	}

	served = versions["2.0"]
	archive.Sha256 = digest(versions["2.0"])

	if changed, message, err := applyArchiveResource(archive, true); err != nil || !changed || message != "would extract" {
		t.Fatalf("dry run after bump: changed=%v message=%q err=%v", changed, message, err)
	}
	if content, _ := os.ReadFile(filepath.Join(dest, "VERSION")); string(content) != "1.0" {
		t.Fatalf("dry run extracted: VERSION = %q", content)
	}

	if changed, _, err := applyArchiveResource(archive, false); err != nil || !changed {
		t.Fatalf("extract after bump: changed=%v err=%v", changed, err)
	}
	if content, _ := os.ReadFile(filepath.Join(dest, "VERSION")); string(content) != "2.0" {
		t.Errorf("VERSION = %q, want the bumped release extracted", content)
	}
	if changed, _, err := applyArchiveResource(archive, false); err != nil || changed {
		t.Errorf("converge after bump: changed=%v err=%v, want idempotent", changed, err)
	}
}

// Adopting an extraction made before the stamp existed: declaring the sha256 of
// the tarball already on disk must not re-extract on every converge.
//
// No sha256 declared yet, so the stamp records what was actually extracted.
func TestApplyArchiveStampAdoptsDeclaredDigest(t *testing.T) {

	data := buildTarGz(t, map[string]string{"VERSION": "1.0"})
	sum := sha256.Sum256(data)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(data)
	}))
	defer server.Close()

	dest := t.TempDir()
	archive := types.Archive{Name: "release", Source: server.URL, Path: dest}
	if changed, _, err := applyArchiveResource(archive, false); err != nil || !changed {
		t.Fatalf("first extract: changed=%v err=%v", changed, err)
	}

	archive.Sha256 = hex.EncodeToString(sum[:])
	if changed, _, err := applyArchiveResource(archive, false); err != nil || changed {
		t.Errorf("declaring the digest already on disk: changed=%v err=%v, want no re-extract", changed, err)
	}
}

// Two archives sharing one destination must not each invalidate the other's
// stamp, or both re-extract on every converge and the report never settles.
func TestApplyArchiveStampsPerResource(t *testing.T) {

	first := buildTarGz(t, map[string]string{"one/VERSION": "1"})
	second := buildTarGz(t, map[string]string{"two/VERSION": "2"})

	serve := func(data []byte) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write(data)
		}))
	}
	firstServer, secondServer := serve(first), serve(second)
	defer firstServer.Close()
	defer secondServer.Close()

	digest := func(data []byte) string {
		sum := sha256.Sum256(data)
		return hex.EncodeToString(sum[:])
	}

	dest := t.TempDir()
	one := types.Archive{Name: "one", Source: firstServer.URL, Path: dest, Sha256: digest(first)}
	two := types.Archive{Name: "two", Source: secondServer.URL, Path: dest, Sha256: digest(second)}

	for _, archive := range []types.Archive{one, two} {
		if changed, _, err := applyArchiveResource(archive, false); err != nil || !changed {
			t.Fatalf("extract %s: changed=%v err=%v", archive.Name, changed, err)
		}
	}

	for _, archive := range []types.Archive{one, two} {
		if changed, _, err := applyArchiveResource(archive, false); err != nil || changed {
			t.Errorf("second converge of %s: changed=%v err=%v, want idempotent", archive.Name, changed, err)
		}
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
