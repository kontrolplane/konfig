package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyArchiveResource fetches a tarball, verifies it against the expected
// sha256, and extracts it into Path. It is skipped when Creates already exists
// (or, without a Creates guard, when Path is already populated).
func applyArchiveResource(archive types.Archive, test bool) (bool, string, error) {

	if archive.Source == "" || archive.Path == "" {
		return false, "", fmt.Errorf("archive resource %q needs a source and a path", archive.Name)
	}

	if archiveSatisfied(archive) {
		return false, "", nil
	}

	if test {
		return true, "would extract", nil
	}

	data, err := download(archive.Source)
	if err != nil {
		return false, "", err
	}

	if archive.Sha256 != "" {
		sum := sha256.Sum256(data)
		got := hex.EncodeToString(sum[:])
		if !strings.EqualFold(got, archive.Sha256) {
			return false, "", fmt.Errorf("archive %q sha256 mismatch: got %s, want %s", archive.Name, got, archive.Sha256)
		}
	}

	if err := os.MkdirAll(archive.Path, 0o755); err != nil {
		return false, "", err
	}

	if err := extractTarball(bytes.NewReader(data), archive.Path); err != nil {
		return false, "", err
	}

	return true, "extracted", nil
}

// archiveSatisfied reports whether the archive is already extracted: the Creates
// guard exists, or (with no guard) the destination is already populated.
func archiveSatisfied(archive types.Archive) bool {

	if archive.Creates != "" {
		_, err := os.Stat(archive.Creates)
		return err == nil
	}

	entries, err := os.ReadDir(archive.Path)
	return err == nil && len(entries) > 0
}

// download fetches the URL and returns its body.
func download(url string) ([]byte, error) {

	response, err := http.Get(url)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetching %s: %s", url, response.Status)
	}

	return io.ReadAll(response.Body)
}

// extractTarball extracts a (optionally gzip-compressed) tar stream into dest,
// rejecting entries that would escape the destination directory.
func extractTarball(reader io.Reader, dest string) error {

	buffered := bufferedPeek(reader)

	var tarReader *tar.Reader
	if gz, err := gzip.NewReader(buffered); err == nil {
		defer gz.Close()
		tarReader = tar.NewReader(gz)
	} else {
		tarReader = tar.NewReader(buffered)
	}

	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}

		target := filepath.Join(dest, header.Name)
		// Reject path traversal (zip-slip): the cleaned target must stay in dest.
		if !strings.HasPrefix(target, filepath.Clean(dest)+string(os.PathSeparator)) && target != filepath.Clean(dest) {
			return fmt.Errorf("archive entry %q escapes destination", header.Name)
		}

		switch header.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, os.FileMode(header.Mode)); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, os.FileMode(header.Mode))
			if err != nil {
				return err
			}
			if _, err := io.Copy(out, tarReader); err != nil {
				out.Close()
				return err
			}
			out.Close()
		case tar.TypeSymlink:
			_ = os.Remove(target)
			if err := os.Symlink(header.Linkname, target); err != nil {
				return err
			}
		}
	}

	return nil
}

// bufferedPeek wraps a reader so gzip detection can consume the header without
// losing bytes for the fallback plain-tar path.
func bufferedPeek(reader io.Reader) io.Reader {

	data, err := io.ReadAll(reader)
	if err != nil {
		return reader
	}
	return bytes.NewReader(data)
}
