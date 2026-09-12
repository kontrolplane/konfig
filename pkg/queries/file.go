package queries

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// PutFileParams carries the fields needed to store an artifact.
type PutFileParams struct {
	OrganisationId uuid.UUID
	Name           string
	Hash           string
	Size           int64
	Content        []byte
}

const putFileQuery = `
INSERT INTO files (organisation_id, name, hash, size, content)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (organisation_id, name)
DO UPDATE SET hash = $3, size = $4, content = $5, updated_at = CURRENT_TIMESTAMP
RETURNING id;
`

// PutFile stores (or replaces) an artifact by name within the organisation.
func PutFile(ctx context.Context, db *sql.DB, args PutFileParams) (uuid.UUID, error) {

	var id uuid.UUID
	err := db.QueryRowContext(ctx, putFileQuery,
		args.OrganisationId,
		args.Name,
		args.Hash,
		args.Size,
		args.Content,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("storing file: %w", err)
	}

	return id, nil
}

const getFileByNameQuery = `
SELECT id, organisation_id, name, hash, size, content, created_at, updated_at
FROM files
WHERE organisation_id = $1 AND name = $2
LIMIT 1;
`

// GetFileByName returns the artifact with the given name, content included.
func GetFileByName(ctx context.Context, db *sql.DB, organisationId uuid.UUID, name string) (types.Artifact, error) {

	row := db.QueryRowContext(ctx, getFileByNameQuery, organisationId, name)

	artifact, err := scanFile(row, true)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Artifact{}, fmt.Errorf("file %q not found", name)
	}
	return artifact, err
}

const getFileByHashQuery = `
SELECT id, organisation_id, name, hash, size, content, created_at, updated_at
FROM files
WHERE organisation_id = $1 AND hash = $2
LIMIT 1;
`

// GetFileByHash returns the artifact with the given content hash, content
// included. It backs the agent's content-addressed fetch.
func GetFileByHash(ctx context.Context, db *sql.DB, organisationId uuid.UUID, hash string) (types.Artifact, error) {

	row := db.QueryRowContext(ctx, getFileByHashQuery, organisationId, hash)

	artifact, err := scanFile(row, true)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Artifact{}, fmt.Errorf("artifact %q not found", hash)
	}
	return artifact, err
}

const listFilesQuery = `
SELECT id, organisation_id, name, hash, size, created_at, updated_at
FROM files
WHERE organisation_id = $1
ORDER BY name ASC;
`

// ListFiles returns the organisation's artifacts as metadata (no content).
func ListFiles(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.Artifact, error) {

	rows, err := db.QueryContext(ctx, listFilesQuery, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing files: %w", err)
	}
	defer rows.Close()

	files := []types.Artifact{}
	for rows.Next() {
		artifact, err := scanFile(rows, false)
		if err != nil {
			return nil, err
		}
		files = append(files, artifact)
	}

	return files, rows.Err()
}

const deleteFileQuery = `
DELETE FROM files WHERE organisation_id = $1 AND name = $2;
`

// DeleteFile removes an artifact from the organisation.
func DeleteFile(ctx context.Context, db *sql.DB, organisationId uuid.UUID, name string) error {

	result, err := db.ExecContext(ctx, deleteFileQuery, organisationId, name)
	if err != nil {
		return fmt.Errorf("deleting file: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("file %q not found", name)
	}

	return nil
}

// scanFile scans an artifact row. When withContent is false the content column
// is not selected (list queries), so it is left nil.
func scanFile(row rowScanner, withContent bool) (types.Artifact, error) {

	var artifact types.Artifact
	var err error

	if withContent {
		err = row.Scan(
			&artifact.Id,
			&artifact.OrganisationId,
			&artifact.Name,
			&artifact.Hash,
			&artifact.Size,
			&artifact.Content,
			&artifact.CreatedAt,
			&artifact.UpdatedAt,
		)
	} else {
		err = row.Scan(
			&artifact.Id,
			&artifact.OrganisationId,
			&artifact.Name,
			&artifact.Hash,
			&artifact.Size,
			&artifact.CreatedAt,
			&artifact.UpdatedAt,
		)
	}
	if err != nil {
		return types.Artifact{}, err
	}

	return artifact, nil
}
