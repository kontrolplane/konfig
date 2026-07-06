package queries

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// CreateModuleParams carries the fields needed to insert a module.
type CreateModuleParams struct {
	OrganisationId uuid.UUID
	Name           string
	Format         string
	Document       string
	Parameters     []types.ModuleParameter
}

const createModuleQuery = `
INSERT INTO modules (
	organisation_id,
	name,
	format,
	document,
	parameters
) VALUES ($1, $2, $3, $4, $5)
RETURNING id;
`

// CreateModule inserts a module into the organisation and returns its id.
func CreateModule(db *sql.DB, args CreateModuleParams) (uuid.UUID, error) {

	parameters, err := marshalParameters(args.Parameters)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRow(createModuleQuery,
		args.OrganisationId,
		args.Name,
		args.Format,
		args.Document,
		parameters,
	).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting module: %w", err)
	}

	return id, nil
}

func marshalParameters(parameters []types.ModuleParameter) ([]byte, error) {

	if parameters == nil {
		parameters = []types.ModuleParameter{}
	}

	return json.Marshal(parameters)
}

const getModuleQuery = `
SELECT id, organisation_id, name, format, document, parameters, created_at, updated_at
FROM modules
WHERE id = $1 AND organisation_id = $2
LIMIT 1;
`

// GetModule returns the module with the given id within the organisation.
func GetModule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) (types.Module, error) {

	row := db.QueryRow(getModuleQuery, id, organisationId)

	module, err := scanModule(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Module{}, fmt.Errorf("module not found")
	}
	return module, err
}

const getModuleByNameQuery = `
SELECT id, organisation_id, name, format, document, parameters, created_at, updated_at
FROM modules
WHERE organisation_id = $1 AND name = $2
LIMIT 1;
`

// GetModuleByName returns the organisation's module with the given name.
func GetModuleByName(db *sql.DB, organisationId uuid.UUID, name string) (types.Module, error) {

	row := db.QueryRow(getModuleByNameQuery, organisationId, name)

	module, err := scanModule(row)
	if errors.Is(err, sql.ErrNoRows) {
		return types.Module{}, fmt.Errorf("module %q not found", name)
	}
	return module, err
}

const listModulesQuery = `
SELECT id, organisation_id, name, format, document, parameters, created_at, updated_at
FROM modules
WHERE organisation_id = $1
ORDER BY name ASC;
`

// ListModules returns the organisation's modules ordered by name.
func ListModules(db *sql.DB, organisationId uuid.UUID) ([]types.Module, error) {

	rows, err := db.Query(listModulesQuery, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing modules: %w", err)
	}
	defer rows.Close()

	modules := []types.Module{}
	for rows.Next() {
		module, err := scanModule(rows)
		if err != nil {
			return nil, err
		}
		modules = append(modules, module)
	}

	return modules, rows.Err()
}

// UpdateModuleParams carries the fields a module update can change.
type UpdateModuleParams struct {
	Name       string
	Format     string
	Document   string
	Parameters []types.ModuleParameter
}

const updateModuleQuery = `
UPDATE modules
SET name = $3,
    format = $4,
    document = $5,
    parameters = $6,
    updated_at = CURRENT_TIMESTAMP
WHERE id = $1 AND organisation_id = $2;
`

// UpdateModule replaces the mutable fields of a module, scoped to the org.
func UpdateModule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateModuleParams) error {

	parameters, err := marshalParameters(args.Parameters)
	if err != nil {
		return err
	}

	result, err := db.Exec(updateModuleQuery,
		id,
		organisationId,
		args.Name,
		args.Format,
		args.Document,
		parameters,
	)
	if err != nil {
		return fmt.Errorf("updating module: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("module not found")
	}

	return nil
}

const deleteModuleQuery = `
DELETE FROM modules WHERE id = $1 AND organisation_id = $2;
`

// DeleteModule removes a module from the organisation.
func DeleteModule(db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.Exec(deleteModuleQuery, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting module: %w", err)
	}

	return nil
}

func scanModule(row rowScanner) (types.Module, error) {

	var module types.Module
	var parameters []byte

	err := row.Scan(
		&module.Id,
		&module.OrganisationId,
		&module.Name,
		&module.Format,
		&module.Document,
		&parameters,
		&module.CreatedAt,
		&module.UpdatedAt,
	)
	if err != nil {
		return types.Module{}, err
	}

	err = json.Unmarshal(parameters, &module.Parameters)
	if err != nil {
		return types.Module{}, err
	}

	return module, nil
}
