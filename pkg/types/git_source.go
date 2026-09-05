package types

import (
	"time"

	"github.com/google/uuid"
)

// GitSource points an organisation at a git repository. The controlplane polls
// it and syncs the repo's files/ directory into the org file store, so config
// artifacts are managed as code (PR-reviewed) rather than pushed via the API.
type GitSource struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Repo           string    `json:"repo"`
	Branch         string    `json:"branch"`
	// WebhookSecret is the capability token in the org's webhook URL
	// (POST /git-source/webhook/{secret}); a forge push triggers a sync.
	WebhookSecret string `json:"webhook_secret,omitempty"`
	// GithubInstallationId is the GitHub App installation cloned with for a
	// private repo; 0 means none (public repo or local path).
	GithubInstallationId int64      `json:"github_installation_id"`
	LastSha              string     `json:"last_sha"`
	LastSyncedAt         *time.Time `json:"last_synced_at"`
	LastError            string     `json:"last_error"`
	CreatedAt            time.Time  `json:"created_at"`
	UpdatedAt            time.Time  `json:"updated_at"`
}
