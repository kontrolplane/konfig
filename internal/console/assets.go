package console

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

// maxCachedSize is the largest file held in memory. The biggest chunk vite
// writes for the console is a few hundred kilobytes, so this is headroom, not a
// tuning knob: anything above it is something nobody expected in the bundle,
// and it is streamed from disk the way every file used to be rather than pinned
// in the heap.
const maxCachedSize = 4 << 20

// minCompressSize is where gzip stops paying for itself. Below it the header
// and trailer eat most of the saving, and the response fits in a packet either
// way.
const minCompressSize = 512

// assets is the bundle held in memory: each file read once, hashed once and
// gzipped once, rather than opened, read and (were it compressed at all)
// compressed again on every request.
//
// It is keyed by name and validated against the stat resolve already did, so a
// file replaced under a mounted CONSOLE_ROOT is noticed on its next request
// instead of being served stale until a restart. The stat was being paid for
// anyway; the read and the compression were not.
type assets struct {
	files fs.FS

	mu      sync.RWMutex
	entries map[string]*asset
}

// asset is one file and everything about it that does not change until the
// file does.
type asset struct {
	modTime time.Time
	size    int64

	contentType string

	raw  []byte
	etag string

	// gz is nil when the file is not worth compressing, either because its
	// type is already compressed (png, woff2) or because gzip did not shrink it
	// enough to matter.
	gz     []byte
	gzETag string
}

func newAssets(files fs.FS) *assets {
	return &assets{files: files, entries: map[string]*asset{}}
}

// serve answers the request from memory, reporting false when the file is not
// one it holds so the caller can fall back to streaming it.
//
// http.ServeContent rather than writing the bytes: it already does
// If-None-Match, If-Modified-Since, Range and HEAD correctly, and the only
// thing it needs from here is a validator and a seekable body.
func (a *assets) serve(w http.ResponseWriter, r *http.Request, name string, info fs.FileInfo) bool {

	entry := a.get(name, info)
	if entry == nil {
		return false
	}

	header := w.Header()
	header.Set("Content-Type", entry.contentType)

	body, etag := entry.raw, entry.etag
	if entry.gz != nil {
		// On every response for a compressible file, not only the gzipped
		// ones: a shared cache that stored the identity response without it
		// would otherwise hand that to a client that asked for gzip, and the
		// reverse is worse.
		header.Add("Vary", "Accept-Encoding")
		if acceptsGzip(r.Header.Values("Accept-Encoding")) {
			body, etag = entry.gz, entry.gzETag
			w = encodedWriter{ResponseWriter: w, encoding: "gzip"}
		}
	}

	// A strong validator per representation, which is what lets index.html be
	// revalidated with a 304 instead of re-downloaded on every navigation.
	header.Set("ETag", etag)
	http.ServeContent(w, r, name, entry.modTime, bytes.NewReader(body))
	return true
}

// get returns the cached file, loading it when it is new or has changed since
// it was loaded, or nil when it should not be held in memory at all.
func (a *assets) get(name string, info fs.FileInfo) *asset {

	a.mu.RLock()
	entry := a.entries[name]
	a.mu.RUnlock()

	if entry != nil && entry.size == info.Size() && entry.modTime.Equal(info.ModTime()) {
		return entry
	}

	if info.Size() > maxCachedSize {
		return nil
	}

	// Loaded outside the lock, so a cold file does not stall requests for the
	// warm ones. Two requests racing on the same cold file both do the work
	// and the second store wins with identical bytes; warm() at startup is what
	// keeps that from happening in practice.
	raw, err := fs.ReadFile(a.files, name)
	if err != nil {
		slog.Warn("could not read a console file", slog.String("name", name), slog.Any("error", err))
		return nil
	}

	entry = newAsset(name, raw, info.ModTime(), info.Size())

	a.mu.Lock()
	a.entries[name] = entry
	a.mu.Unlock()

	return entry
}

// warm loads the whole bundle before the first request, so no visitor pays
// for a best-compression gzip of the main chunk and the cache is never filled
// by racing requests.
func (a *assets) warm() {

	started := time.Now()
	var count, rawBytes, gzBytes int

	err := fs.WalkDir(a.files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			slog.Warn("could not walk the console bundle", slog.String("name", name), slog.Any("error", err))
			return nil
		}
		// config.js is never cached; see Handler.
		if d.IsDir() || name == configFile || !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		if entry := a.get(name, info); entry != nil {
			count++
			rawBytes += len(entry.raw)
			gzBytes += len(entry.gz)
		}
		return nil
	})
	if err != nil {
		slog.Warn("could not warm the console bundle", slog.Any("error", err))
	}

	slog.Info("loaded the console bundle",
		slog.Int("files", count),
		slog.Int("bytes", rawBytes),
		slog.Int("gzip_bytes", gzBytes),
		slog.Duration("took", time.Since(started)))
}

func newAsset(name string, raw []byte, modTime time.Time, size int64) *asset {

	contentType := mime.TypeByExtension(path.Ext(name))
	if contentType == "" {
		// The same fallback ServeContent would have used.
		contentType = http.DetectContentType(raw)
	}

	tag := contentHash(raw)
	entry := &asset{
		modTime:     modTime,
		size:        size,
		contentType: contentType,
		raw:         raw,
		etag:        `"` + tag + `"`,
	}

	if len(raw) >= minCompressSize && compressible(contentType) {
		// Only kept when it saves at least a tenth: below that the client
		// spends more inflating it than the transfer saved.
		if gz := gzipBytes(raw); gz != nil && len(gz)*10 <= len(raw)*9 {
			entry.gz = gz
			// Distinct from the identity tag, because a strong ETag names one
			// exact sequence of bytes and these are different bytes.
			entry.gzETag = `"` + tag + `-gz"`
		}
	}

	return entry
}

// contentHash names the content rather than the file's metadata, so two
// replicas built from the same bundle agree on every ETag and a load balancer
// moving a client between them still gets 304s. 96 bits is far past any
// collision a bundle could produce.
func contentHash(raw []byte) string {
	sum := sha256.Sum256(raw)
	return base64.RawURLEncoding.EncodeToString(sum[:12])
}

// gzipBytes compresses at the best level, which would be a poor trade per
// request and is a free one here: each file is compressed once per process.
// That is also why there is no writer pool.
func gzipBytes(raw []byte) []byte {
	var buffer bytes.Buffer
	writer, err := gzip.NewWriterLevel(&buffer, gzip.BestCompression)
	if err != nil {
		return nil
	}
	if _, err := writer.Write(raw); err != nil {
		return nil
	}
	if err := writer.Close(); err != nil {
		return nil
	}
	return buffer.Bytes()
}

// compressible reports whether a type is text-like. Images, fonts and archives
// that are already compressed gain nothing and cost a decode on the client.
func compressible(contentType string) bool {

	mediaType, _, _ := strings.Cut(contentType, ";")
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))

	if strings.HasPrefix(mediaType, "text/") {
		return true
	}

	switch mediaType {
	case "application/javascript",
		"application/json",
		"application/manifest+json",
		"application/xml",
		"application/wasm",
		"image/svg+xml",
		"image/x-icon",
		"image/vnd.microsoft.icon",
		"font/ttf",
		"font/otf":
		return true
	}

	return false
}

// acceptsGzip reads Accept-Encoding the way RFC 9110 says to, rather than with
// a substring match: "gzip;q=0" is a refusal, and "*" covers gzip only when
// gzip is not named on its own.
func acceptsGzip(values []string) bool {

	gzipQ, anyQ := -1.0, -1.0

	for _, value := range values {
		for part := range strings.SplitSeq(value, ",") {
			coding, params, _ := strings.Cut(part, ";")
			coding = strings.ToLower(strings.TrimSpace(coding))

			q := 1.0
			for param := range strings.SplitSeq(params, ";") {
				key, raw, ok := strings.Cut(strings.TrimSpace(param), "=")
				if !ok || !strings.EqualFold(strings.TrimSpace(key), "q") {
					continue
				}
				parsed, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
				if err != nil {
					parsed = 0
				}
				q = parsed
			}

			switch coding {
			case "gzip", "x-gzip":
				gzipQ = max(gzipQ, q)
			case "*":
				anyQ = max(anyQ, q)
			}
		}
	}

	if gzipQ >= 0 {
		return gzipQ > 0
	}
	return anyQ > 0
}

// encodedWriter labels the body as gzip only when the body is actually sent.
//
// Setting Content-Encoding before ServeContent would make it drop
// Content-Length (it assumes a wrapper is compressing on the fly), turning
// every asset into a chunked response; and an error it writes, like a 416,
// carries no gzip body to label. Adding the header at WriteHeader for the two
// statuses that carry these bytes avoids both.
type encodedWriter struct {
	http.ResponseWriter
	encoding string
}

func (w encodedWriter) WriteHeader(code int) {
	if code == http.StatusOK || code == http.StatusPartialContent {
		w.Header().Set("Content-Encoding", w.encoding)
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w encodedWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}
