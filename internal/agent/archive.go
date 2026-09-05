package agent

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// archiveStampPrefix names the file recording which archive produced the current
// contents of a destination. Without it a populated directory looks satisfied
// forever, so bumping sha256 to roll out a new release is a silent no-op: the old
// binary keeps running and the report reads "unchanged".
const archiveStampPrefix = ".konfig-archive"

// applyArchiveResource fetches a tarball, verifies it against the expected
// sha256, and extracts it into Path. It is skipped when the destination already
// holds this exact archive: the Creates guard (or a populated Path) plus, when a
// sha256 is declared, a stamp matching it.
//
// Stamp what was extracted, not what was declared, so a document that later
// adds the sha256 of the tarball already on disk does not re-extract. A
// stamp that cannot be written is reported rather than swallowed: the
// resource would otherwise re-extract and read "changed" on every converge
// from now on.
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

	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])

	if archive.Sha256 != "" && !strings.EqualFold(digest, archive.Sha256) {
		return false, "", fmt.Errorf("archive %q sha256 mismatch: got %s, want %s", archive.Name, digest, archive.Sha256)
	}

	if err := os.MkdirAll(archive.Path, 0o755); err != nil {
		return false, "", err
	}

	if err := extractTarball(bytes.NewReader(data), archive.Path); err != nil {
		return false, "", err
	}

	if err := writeArchiveStamp(archive, digest); err != nil {
		return true, fmt.Sprintf("extracted (version stamp not written: %v)", err), nil
	}

	return true, "extracted", nil
}

// archiveSatisfied reports whether the destination already holds this archive.
// Presence alone is not enough: a directory extracted from last month's release
// looks just as populated as one holding the declared sha256, which is why a
// version bump used to converge as "unchanged" forever.
//
// With no declared digest there is nothing to compare a stamp against, so
// the destination's mere presence remains the only guard konfig has.
func archiveSatisfied(archive types.Archive) bool {

	if !archiveExtracted(archive) {
		return false
	}

	if archive.Sha256 == "" {
		return true
	}

	stamped, err := os.ReadFile(archiveStampPath(archive))
	if err != nil {
		return false
	}

	return strings.EqualFold(strings.TrimSpace(string(stamped)), archive.Sha256)
}

// archiveExtracted reports whether an extraction has happened at all: the Creates
// guard exists, or (with no guard) the destination holds something other than
// konfig's own stamp.
func archiveExtracted(archive types.Archive) bool {

	if archive.Creates != "" {
		_, err := os.Stat(archive.Creates)
		return err == nil
	}

	entries, err := os.ReadDir(archive.Path)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), archiveStampPrefix) {
			return true
		}
	}

	return false
}

// archiveStampPath is the stamp file for this resource, inside the destination so
// it disappears when the destination does. It carries the resource name because
// two archives can legitimately extract into one tree, and a shared stamp would
// make them fight each other into re-extracting on every converge.
func archiveStampPath(archive types.Archive) string {

	safe := strings.NewReplacer("/", "_", `\`, "_", "..", "_").Replace(archive.Name)

	return filepath.Join(archive.Path, archiveStampPrefix+"-"+safe)
}

// writeArchiveStamp records the digest that produced the current contents.
func writeArchiveStamp(archive types.Archive, digest string) error {

	return os.WriteFile(archiveStampPath(archive), []byte(digest+"\n"), 0o644)
}

// downloadClient bounds an archive fetch. Two different limits, because they catch
// different failures: ResponseHeaderTimeout fails a server that accepts the
// connection and then says nothing, while the overall Timeout covers a body that
// trickles forever. The overall bound is generous because a release tarball over a
// slow link is legitimately minutes long, and killing a real download is worse
// than waiting for it.
var downloadClient = &http.Client{
	Timeout: 15 * time.Minute,
	Transport: &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	},
}

// download fetches the URL and returns its body.
func download(url string) ([]byte, error) {

	response, err := downloadClient.Get(url)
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
//
// Reject path traversal (zip-slip): the cleaned target must stay in dest.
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
