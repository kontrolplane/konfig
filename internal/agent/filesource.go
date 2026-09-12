package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

const artifactRequestTimeout = 15 * time.Second

// artifactRequester fetches an artifact's content over the message bus. It is a
// seam so the fetch path can be unit-tested without a live NATS server;
// *messagebus.MessageBus satisfies it.
type artifactRequester interface {
	RequestArtifact(request *types.ArtifactRequest, timeout time.Duration) (*types.ArtifactReply, error)
}

// fileSource fetches konfig:// file content from the controlplane by sha256 over
// NATS request/reply and caches it on disk, so a converge whose sources are
// unchanged transfers nothing. It is nil when the agent has no message bus, in
// which case sourced files cannot be resolved.
type fileSource struct {
	requester artifactRequester
	// token is read at request time rather than captured, so a credential issued
	// by a retried enrolment is the one actually presented.
	token    func() string
	cacheDir string
}

// activeFileSource is set at startup; package-level so the stateless
// applyFileResource path can reach it without threading it through.
var activeFileSource *fileSource

// currentToken reads the token, tolerating a source built without one.
//
// A nil accessor here would be a panic on the converge path - the one place an
// agent must not crash - so it degrades to the empty token the controlplane
// already knows how to refuse.
func (f *fileSource) currentToken() string {
	if f == nil || f.token == nil {
		return ""
	}
	return f.token()
}

func newFileSource(requester artifactRequester, token func() string) *fileSource {
	if requester == nil {
		return nil
	}

	cacheDir := os.Getenv("KONFIG_CACHE_DIR")
	if cacheDir == "" {
		base, err := os.UserCacheDir()
		if err != nil {
			base = os.TempDir()
		}
		cacheDir = filepath.Join(base, "konfig", "artifacts")
	}

	return &fileSource{
		requester: requester,
		token:     token,
		cacheDir:  cacheDir,
	}
}

// resolveFileSource fills a file's Content from its SourceHash, reading the
// local cache first and fetching from the controlplane only on a miss. It is a
// no-op for files the controlplane already inlined (empty SourceHash).
func resolveFileSource(file *types.File) error {

	if file.SourceHash == "" {
		return nil
	}
	if activeFileSource == nil {
		return fmt.Errorf("file %q needs source %q but the agent has no message bus", file.Name, file.Source)
	}

	content, err := activeFileSource.content(file.SourceHash)
	if err != nil {
		return fmt.Errorf("resolving source for file %q: %w", file.Name, err)
	}

	file.Content = string(content)
	return nil
}

// content returns the artifact bytes for a hash, from cache or the controlplane.
//
// Cache best-effort; a failed write just means the next converge refetches.
func (f *fileSource) content(hash string) ([]byte, error) {

	cachePath := filepath.Join(f.cacheDir, hash)

	if cached, err := os.ReadFile(cachePath); err == nil && hashMatches(cached, hash) {
		return cached, nil
	}

	if f.requester == nil {
		return nil, fmt.Errorf("artifact %q not cached and no message bus to fetch it", hash)
	}

	content, err := f.fetch(hash)
	if err != nil {
		return nil, err
	}

	if !hashMatches(content, hash) {
		return nil, fmt.Errorf("artifact %q failed hash verification", hash)
	}

	if err := os.MkdirAll(f.cacheDir, 0o755); err == nil {
		os.WriteFile(cachePath, content, 0o600)
	}

	return content, nil
}

func (f *fileSource) fetch(hash string) ([]byte, error) {

	reply, err := f.requester.RequestArtifact(
		&types.ArtifactRequest{Hash: hash, Token: f.currentToken()},
		artifactRequestTimeout,
	)
	if err != nil {
		return nil, err
	}
	if reply.Error != "" {
		return nil, fmt.Errorf("controlplane: %s", reply.Error)
	}

	return reply.Content, nil
}

func hashMatches(content []byte, hash string) bool {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:]) == hash
}
