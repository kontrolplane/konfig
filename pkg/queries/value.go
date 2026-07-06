package queries

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// CreateValueParams carries the fields needed to insert a value.
type CreateValueParams struct {
	OrganisationId uuid.UUID
	Name           string
	Selector       types.Selector
	Data           map[string]string
	Priority       int
}

const createValueQuery = `
INSERT INTO values (
	organisation_id,
	name,
	selector,
	data,
	priority
) VALUES ($1, $2, $3, $4, $5)
RETURNING id;
`

// CreateValue inserts a value into the organisation and returns its id.
func CreateValue(db *sql.DB, args CreateValueParams) (uuid.UUID, error) {

	selector, err := json.Marshal(args.Selector)
	if err != nil {
		return uuid.Nil, err
	}

	data, err := json.Marshal(args.Data)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRow(createValueQuery,
		args.OrganisationId,
		args.Name,
		selector,
		data,
		args.Priority,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting value: %w", err)
	}

	return id, nil
}

const getValueQuery = `
SELECT id, organisation_id, name, selector, data, priority, created_at, updated_at
FROM values
WHERE id = $1 AND organisation_id = $2
LIMIT 1;
`

// GetValue returns the value with the given id within the organisation.
func GetValue(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Value, error) {

	row := db.QueryRow(getValueQuery, id, organisationId)

	value, err := scanValue(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Value{}, fmt.Errorf("value not found")
	}
	return value, err
}

const listValuesQuery = `
SELECT id, organisation_id, name, selector, data, priority, created_at, updated_at
FROM values
WHERE organisation_id = $1
ORDER BY priority ASC, name ASC;
`

// ListValues returns the organisation's values ordered by priority then name
// (the order in which their data should be merged, lowest priority first).
func ListValues(db *sql.DB, organisationId uuid.UUID) ([]types.Value, error) {

	rows, err := db.Query(listValuesQuery, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing values: %w", err)
	}
	defer rows.Close()

	values := []types.Value{}
	for rows.Next() {
		value, err := scanValue(rows)
		if err != nil {
			return nil, err
		}
		values = append(values, value)
	}

	return values, rows.Err()
}

// UpdateValueParams carries the fields a value update can change.
type UpdateValueParams struct {
	Name     string
	Selector types.Selector
	Data     map[string]string
	Priority int
}

const updateValueQuery = `
UPDATE values
SET name = $3,
    selector = $4,
    data = $5,
    priority = $6,
    updated_at = CURRENT_TIMESTAMP
WHERE id = $1 AND organisation_id = $2;
`

// UpdateValue replaces the mutable fields of a value, scoped to the org.
func UpdateValue(db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateValueParams) error {

	selector, err := json.Marshal(args.Selector)
	if err != nil {
		return err
	}

	data, err := json.Marshal(args.Data)
	if err != nil {
		return err
	}

	result, err := db.Exec(updateValueQuery,
		id,
		organisationId,
		args.Name,
		selector,
		data,
		args.Priority,
	)
	if err != nil {
		return fmt.Errorf("updating value: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("value not found")
	}

	return nil
}

const deleteValueQuery = `
DELETE FROM values WHERE id = $1 AND organisation_id = $2;
`

// DeleteValue removes a value from the organisation.
func DeleteValue(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.Exec(deleteValueQuery, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting value: %w", err)
	}

	return nil
}

func scanValue(row rowScanner) (types.Value, error) {

	var value types.Value
	var selector []byte
	var data []byte

	err := row.Scan(
		&value.Id,
		&value.OrganisationId,
		&value.Name,
		&selector,
		&data,
		&value.Priority,
		&value.CreatedAt,
		&value.UpdatedAt,
	)
	if err != nil {
		return types.Value{}, err
	}

	err = json.Unmarshal(selector, &value.Selector)
	if err != nil {
		return types.Value{}, err
	}

	err = json.Unmarshal(data, &value.Data)
	if err != nil {
		return types.Value{}, err
	}

	return value, nil
}
