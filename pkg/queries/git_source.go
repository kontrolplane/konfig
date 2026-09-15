package queries

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const putGitSourceQuery = `
INSERT INTO git_sources (organisation_id, repo, branch, webhook_secret)
VALUES ($1, $2, $3, $4)
ON CONFLICT (organisation_id)
DO UPDATE SET repo = $2, branch = $3, updated_at = CURRENT_TIMESTAMP;
`

// PutGitSource sets (or replaces) the organisation's git source. A webhook
// secret is generated on first insert and kept on update, so the webhook URL
// stays stable when the repo or branch changes.
func PutGitSource(ctx context.Context, db *sql.DB, organisationId uuid.UUID, repo, branch string) error {

	if branch == "" {
		branch = "main"
	}

	secret, err := randomToken()
	if err != nil {
		return err
	}

	_, err = db.ExecContext(ctx, putGitSourceQuery, organisationId, repo, branch, secret)
	if err != nil {
		return fmt.Errorf("storing git source: %w", err)
	}

	return nil
}

const gitSourceColumns = `id, organisation_id, repo, branch, webhook_secret, github_installation_id, last_sha, last_synced_at, last_error, created_at, updated_at`

// SetGitSourceInstallation records the GitHub App installation for the org's git
// source, so the sync clones its private repo with an installation token. The
// git source must already exist (the user sets the repo first, then installs the
// app); it returns an error when there is none.
func SetGitSourceInstallation(ctx context.Context, db *sql.DB, organisationId uuid.UUID, installationId int64) error {

	result, err := db.ExecContext(ctx,
		`UPDATE git_sources SET github_installation_id = $2, updated_at = CURRENT_TIMESTAMP WHERE organisation_id = $1;`,
		organisationId, installationId,
	)
	if err != nil {
		return fmt.Errorf("setting git source installation: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("no git source configured")
	}

	return nil
}

// GitSourceByWebhookSecret resolves a webhook capability URL to its git source.
func GitSourceByWebhookSecret(ctx context.Context, db *sql.DB, secret string) (types.GitSource, error) {

	if secret == "" {
		return types.GitSource{}, fmt.Errorf("no git source for webhook")
	}

	row := db.QueryRowContext(ctx, `SELECT `+gitSourceColumns+` FROM git_sources WHERE webhook_secret = $1 LIMIT 1;`, secret)

	source, err := scanGitSource(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.GitSource{}, fmt.Errorf("no git source for webhook")
	}
	return source, err
}

// GetGitSource returns the organisation's git source.
func GetGitSource(ctx context.Context, db *sql.DB, organisationId uuid.UUID) (types.GitSource, error) {

	row := db.QueryRowContext(ctx, `SELECT `+gitSourceColumns+` FROM git_sources WHERE organisation_id = $1 LIMIT 1;`, organisationId)

	source, err := scanGitSource(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.GitSource{}, fmt.Errorf("no git source configured")
	}
	return source, err
}

// ListGitSources returns every organisation's git source (for the poll loop).
func ListGitSources(ctx context.Context, db *sql.DB) ([]types.GitSource, error) {

	rows, err := db.QueryContext(ctx, `SELECT `+gitSourceColumns+` FROM git_sources;`)
	if err != nil {
		return nil, fmt.Errorf("listing git sources: %w", err)
	}
	defer rows.Close()

	sources := []types.GitSource{}
	for rows.Next() {
		source, err := scanGitSource(rows)
		if err != nil {
			return nil, err
		}
		sources = append(sources, source)
	}

	return sources, rows.Err()
}

// UpdateGitSourceStatus records the outcome of a sync attempt.
func UpdateGitSourceStatus(ctx context.Context, db *sql.DB, organisationId uuid.UUID, sha, syncError string) error {

	// last_sha is kept when the caller has none to offer.
	//
	// A failed sync returns an empty sha, and this wrote it - so one 401 blanked
	// the column even though the organisation's config was still the last good
	// commit. That column is not cosmetic: render reads it and it is stamped into
	// every dispatched task as source_sha, so a single credential failure
	// silently stripped provenance from every converge until a sync succeeded
	// again. It is the same shape as the heartbeat fix in 8bdff5f, and the
	// ls-remote fast path depends on the column being trustworthy.
	_, err := db.ExecContext(ctx, `
UPDATE git_sources
SET last_sha = COALESCE(NULLIF($2, ''), last_sha),
    last_error = $3,
    last_synced_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP
WHERE organisation_id = $1;`, organisationId, sha, syncError)
	if err != nil {
		return fmt.Errorf("updating git source status: %w", err)
	}

	return nil
}

// DeleteGitSource removes the organisation's git source.
func DeleteGitSource(ctx context.Context, db *sql.DB, organisationId uuid.UUID) error {

	result, err := db.ExecContext(ctx, `DELETE FROM git_sources WHERE organisation_id = $1;`, organisationId)
	if err != nil {
		return fmt.Errorf("deleting git source: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("no git source configured")
	}

	return nil
}

func scanGitSource(row rowScanner) (types.GitSource, error) {

	var source types.GitSource
	err := row.Scan(
		&source.Id,
		&source.OrganisationId,
		&source.Repo,
		&source.Branch,
		&source.WebhookSecret,
		&source.GithubInstallationId,
		&source.LastSha,
		&source.LastSyncedAt,
		&source.LastError,
		&source.CreatedAt,
		&source.UpdatedAt,
	)
	if err != nil {
		return types.GitSource{}, err
	}

	return source, nil
}
