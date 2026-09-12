package queries

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// CreateProfileParams carries the fields needed to insert a profile.
type CreateProfileParams struct {
	OrganisationId uuid.UUID
	Name           string
	Selector       types.Selector
	Document       string
	DocumentPath   string
	Includes       []types.Include
	Priority       int
}

// Upsert on (organisation_id, name) rather than a plain insert.
//
// 0025 made that pair unique, which is what stops a duplicate profile becoming
// undeletable through the reconciler. The constraint alone would turn a race
// that used to produce a duplicate into a race that produces an error: each
// reconcile step is its own autocommit statement, and the syncer has both a poll
// loop and a webhook, so two syncs can each read an organisation without a
// profile and each try to create it. Converging on conflict makes the loser of
// that race write the same row the winner did, which is the outcome a reconciler
// wants - the declared state is the declared state regardless of who applied it.
const createProfileQuery = `
INSERT INTO profiles (
	organisation_id,
	name,
	selector,
	document,
	document_path,
	includes,
	priority
) VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (organisation_id, name) DO UPDATE SET
	selector      = EXCLUDED.selector,
	document      = EXCLUDED.document,
	document_path = EXCLUDED.document_path,
	includes      = EXCLUDED.includes,
	priority      = EXCLUDED.priority,
	updated_at    = CURRENT_TIMESTAMP
RETURNING id;
`

// CreateProfile inserts a profile into the organisation and returns its id.
func CreateProfile(ctx context.Context, db *sql.DB, args CreateProfileParams) (uuid.UUID, error) {

	selector, err := json.Marshal(args.Selector)
	if err != nil {
		return uuid.Nil, err
	}

	includes, err := marshalIncludes(args.Includes)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRowContext(ctx, createProfileQuery,
		args.OrganisationId,
		args.Name,
		selector,
		args.Document,
		args.DocumentPath,
		includes,
		args.Priority,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting profile: %w", err)
	}

	return id, nil
}

// marshalIncludes serialises a profile's includes, defaulting nil to an empty
// JSON array so the column is never null.
func marshalIncludes(includes []types.Include) ([]byte, error) {

	if includes == nil {
		includes = []types.Include{}
	}

	return json.Marshal(includes)
}

const getProfileQuery = `
SELECT id, organisation_id, name, selector, document, document_path, includes, priority, created_at, updated_at
FROM profiles
WHERE id = $1 AND organisation_id = $2
LIMIT 1;
`

// GetProfile returns the profile with the given id within the organisation.
func GetProfile(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Profile, error) {

	row := db.QueryRowContext(ctx, getProfileQuery, id, organisationId)

	profile, err := scanProfile(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Profile{}, fmt.Errorf("profile not found")
	}
	return profile, err
}

const listProfilesQuery = `
SELECT id, organisation_id, name, selector, document, document_path, includes, priority, created_at, updated_at
FROM profiles
WHERE organisation_id = $1
ORDER BY priority ASC, name ASC;
`

// ListProfiles returns the organisation's profiles ordered by priority then
// name. This is also the order Merge expects (lowest priority first).
func ListProfiles(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.Profile, error) {

	rows, err := db.QueryContext(ctx, listProfilesQuery, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing profiles: %w", err)
	}
	defer rows.Close()

	profiles := []types.Profile{}
	for rows.Next() {
		profile, err := scanProfile(rows)
		if err != nil {
			return nil, err
		}
		profiles = append(profiles, profile)
	}

	return profiles, rows.Err()
}

// UpdateProfileParams carries the fields a profile update can change.
type UpdateProfileParams struct {
	Name         string
	Selector     types.Selector
	Document     string
	DocumentPath string
	Includes     []types.Include
	Priority     int
}

const updateProfileQuery = `
UPDATE profiles
SET name = $3,
    selector = $4,
    document = $5,
    document_path = $6,
    includes = $7,
    priority = $8,
    updated_at = CURRENT_TIMESTAMP
WHERE id = $1 AND organisation_id = $2;
`

// UpdateProfile replaces the mutable fields of a profile, scoped to the org.
func UpdateProfile(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateProfileParams) error {

	selector, err := json.Marshal(args.Selector)
	if err != nil {
		return err
	}

	includes, err := marshalIncludes(args.Includes)
	if err != nil {
		return err
	}

	result, err := db.ExecContext(ctx, updateProfileQuery,
		id,
		organisationId,
		args.Name,
		selector,
		args.Document,
		args.DocumentPath,
		includes,
		args.Priority,
	)
	if err != nil {
		return fmt.Errorf("updating profile: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("profile not found")
	}

	return nil
}

const deleteProfileQuery = `
DELETE FROM profiles WHERE id = $1 AND organisation_id = $2;
`

// DeleteProfile removes a profile from the organisation.
func DeleteProfile(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.ExecContext(ctx, deleteProfileQuery, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting profile: %w", err)
	}

	return nil
}

func scanProfile(row rowScanner) (types.Profile, error) {

	var profile types.Profile
	var selector []byte
	var includes []byte

	err := row.Scan(
		&profile.Id,
		&profile.OrganisationId,
		&profile.Name,
		&selector,
		&profile.Document,
		&profile.DocumentPath,
		&includes,
		&profile.Priority,
		&profile.CreatedAt,
		&profile.UpdatedAt,
	)
	if err != nil {
		return types.Profile{}, err
	}

	err = json.Unmarshal(selector, &profile.Selector)
	if err != nil {
		return types.Profile{}, err
	}

	err = json.Unmarshal(includes, &profile.Includes)
	if err != nil {
		return types.Profile{}, err
	}

	return profile, nil
}

const organisationByAgentTokenQuery = `
SELECT id FROM organisations WHERE agent_token = $1 LIMIT 1;
`

// OrganisationByAgentToken resolves an agent enrolment token to its
// organisation id, or uuid.Nil when no organisation owns the token.
func OrganisationByAgentToken(ctx context.Context, db *sql.DB, token string) (uuid.UUID, error) {

	if token == "" {
		return uuid.Nil, nil
	}

	var organisationId uuid.UUID
	err := db.QueryRowContext(ctx, organisationByAgentTokenQuery, token).Scan(&organisationId)
	if errors.Is(err, sql.ErrNoRows) {
		return uuid.Nil, nil
	}
	if err != nil {
		return uuid.Nil, fmt.Errorf("resolving agent token: %w", err)
	}

	return organisationId, nil
}

const getAgentTokenQuery = `
SELECT COALESCE(agent_token, '') FROM organisations WHERE id = $1 LIMIT 1;
`

// GetAgentToken returns the organisation's current agent enrolment token.
func GetAgentToken(ctx context.Context, db *sql.DB, organisationId uuid.UUID) (string, error) {

	var token string
	err := db.QueryRowContext(ctx, getAgentTokenQuery, organisationId).Scan(&token)
	if err != nil {
		return "", fmt.Errorf("fetching agent token: %w", err)
	}

	return token, nil
}

const setAgentTokenQuery = `
UPDATE organisations SET agent_token = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1;
`

// RegenerateAgentToken generates a fresh enrolment token for the organisation
// and returns it.
func RegenerateAgentToken(ctx context.Context, db *sql.DB, organisationId uuid.UUID) (string, error) {

	token, err := randomToken()
	if err != nil {
		return "", err
	}

	_, err = db.ExecContext(ctx, setAgentTokenQuery, organisationId, token)
	if err != nil {
		return "", fmt.Errorf("storing agent token: %w", err)
	}

	return token, nil
}

// randomToken generates a URL-safe random token.
func randomToken() (string, error) {

	buffer := make([]byte, 24)

	_, err := rand.Read(buffer)
	if err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(buffer), nil
}
