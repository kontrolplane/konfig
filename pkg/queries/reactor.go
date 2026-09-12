package queries

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const reactorColumns = `id, organisation_id, name, category, event, action, function, args, webhook_url, created_at, updated_at`

// CreateReactorParams carries the fields needed to insert a reactor.
type CreateReactorParams struct {
	OrganisationId uuid.UUID
	Name           string
	Category       string
	Event          string
	Action         string
	Function       string
	Args           map[string]interface{}
	WebhookURL     string
}

const createReactorQuery = `
INSERT INTO reactors (organisation_id, name, category, event, action, function, args, webhook_url)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING id;
`

// CreateReactor inserts a reactor into the organisation and returns its id.
func CreateReactor(ctx context.Context, db *sql.DB, args CreateReactorParams) (uuid.UUID, error) {

	encodedArgs, err := marshalArgs(args.Args)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRowContext(ctx, createReactorQuery,
		args.OrganisationId,
		args.Name,
		args.Category,
		args.Event,
		args.Action,
		args.Function,
		encodedArgs,
		args.WebhookURL,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting reactor: %w", err)
	}

	return id, nil
}

func marshalArgs(args map[string]interface{}) ([]byte, error) {
	if args == nil {
		args = map[string]interface{}{}
	}
	return json.Marshal(args)
}

// GetReactor returns the reactor with the given id within the organisation.
func GetReactor(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Reactor, error) {

	row := db.QueryRowContext(ctx, `SELECT `+reactorColumns+` FROM reactors WHERE id = $1 AND organisation_id = $2 LIMIT 1;`, id, organisationId)

	reactor, err := scanReactor(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Reactor{}, fmt.Errorf("reactor not found")
	}
	return reactor, err
}

// ListReactors returns the organisation's reactors ordered by name.
func ListReactors(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.Reactor, error) {

	rows, err := db.QueryContext(ctx, `SELECT `+reactorColumns+` FROM reactors WHERE organisation_id = $1 ORDER BY name ASC;`, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing reactors: %w", err)
	}
	defer rows.Close()

	reactors := []types.Reactor{}
	for rows.Next() {
		reactor, err := scanReactor(rows)
		if err != nil {
			return nil, err
		}
		reactors = append(reactors, reactor)
	}

	return reactors, rows.Err()
}

// MatchReactors returns the organisation's reactors whose pattern matches an
// event of the given category and name. An empty category or event on a reactor
// is a wildcard for that field.
func MatchReactors(ctx context.Context, db *sql.DB, organisationId uuid.UUID, category, event string) ([]types.Reactor, error) {

	rows, err := db.QueryContext(ctx, `SELECT `+reactorColumns+`
FROM reactors
WHERE organisation_id = $1
  AND (category = '' OR category = $2)
  AND (event = '' OR event = $3)
ORDER BY name ASC;`, organisationId, category, event)
	if err != nil {
		return nil, fmt.Errorf("matching reactors: %w", err)
	}
	defer rows.Close()

	reactors := []types.Reactor{}
	for rows.Next() {
		reactor, err := scanReactor(rows)
		if err != nil {
			return nil, err
		}
		reactors = append(reactors, reactor)
	}

	return reactors, rows.Err()
}

// UpdateReactorParams carries the fields a reactor update can change.
type UpdateReactorParams struct {
	Name       string
	Category   string
	Event      string
	Action     string
	Function   string
	Args       map[string]interface{}
	WebhookURL string
}

const updateReactorQuery = `
UPDATE reactors
SET name = $3, category = $4, event = $5, action = $6, function = $7, args = $8, webhook_url = $9,
    updated_at = CURRENT_TIMESTAMP
WHERE id = $1 AND organisation_id = $2;
`

// UpdateReactor replaces the mutable fields of a reactor, scoped to the org.
func UpdateReactor(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateReactorParams) error {

	encodedArgs, err := marshalArgs(args.Args)
	if err != nil {
		return err
	}

	result, err := db.ExecContext(ctx, updateReactorQuery,
		id,
		organisationId,
		args.Name,
		args.Category,
		args.Event,
		args.Action,
		args.Function,
		encodedArgs,
		args.WebhookURL,
	)
	if err != nil {
		return fmt.Errorf("updating reactor: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("reactor not found")
	}

	return nil
}

// DeleteReactor removes a reactor from the organisation.
func DeleteReactor(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	result, err := db.ExecContext(ctx, `DELETE FROM reactors WHERE id = $1 AND organisation_id = $2;`, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting reactor: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("reactor not found")
	}

	return nil
}

func scanReactor(row rowScanner) (types.Reactor, error) {

	var reactor types.Reactor
	var encodedArgs []byte

	err := row.Scan(
		&reactor.Id,
		&reactor.OrganisationId,
		&reactor.Name,
		&reactor.Category,
		&reactor.Event,
		&reactor.Action,
		&reactor.Function,
		&encodedArgs,
		&reactor.WebhookURL,
		&reactor.CreatedAt,
		&reactor.UpdatedAt,
	)
	if err != nil {
		return types.Reactor{}, err
	}

	if len(encodedArgs) > 0 {
		if err := json.Unmarshal(encodedArgs, &reactor.Args); err != nil {
			return types.Reactor{}, err
		}
	}

	return reactor, nil
}
