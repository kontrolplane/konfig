package queries

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// CreateSSHHostParams carries the fields needed to insert an SSH host.
type CreateSSHHostParams struct {
	OrganisationId uuid.UUID
	Name           string
	Address        string
	User           string
	Port           int
	Facts          map[string]string
}

const createSSHHostQuery = `
INSERT INTO ssh_hosts (organisation_id, name, address, ssh_user, port, facts)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id;
`

// CreateSSHHost inserts an SSH host into the organisation and returns its id.
func CreateSSHHost(ctx context.Context, db *sql.DB, args CreateSSHHostParams) (uuid.UUID, error) {

	facts, err := marshalFacts(args.Facts)
	if err != nil {
		return uuid.Nil, err
	}

	var id uuid.UUID
	err = db.QueryRowContext(ctx, createSSHHostQuery, args.OrganisationId, args.Name, args.Address, args.User, args.Port, facts).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("inserting ssh host: %w", err)
	}
	return id, nil
}

// UpdateSSHHostParams carries the fields an SSH host update can change.
type UpdateSSHHostParams struct {
	Name    string
	Address string
	User    string
	Port    int
	Facts   map[string]string
}

const updateSSHHostQuery = `
UPDATE ssh_hosts
SET name = $3, address = $4, ssh_user = $5, port = $6, facts = $7, updated_at = CURRENT_TIMESTAMP
WHERE id = $1 AND organisation_id = $2;
`

// UpdateSSHHost replaces the mutable fields of an SSH host, scoped to the org.
func UpdateSSHHost(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID, args UpdateSSHHostParams) error {

	facts, err := marshalFacts(args.Facts)
	if err != nil {
		return err
	}

	_, err = db.ExecContext(ctx, updateSSHHostQuery, id, organisationId, args.Name, args.Address, args.User, args.Port, facts)
	if err != nil {
		return fmt.Errorf("updating ssh host: %w", err)
	}
	return nil
}

const listSSHHostsQuery = `
SELECT id, organisation_id, name, address, ssh_user, port, facts, created_at, updated_at
FROM ssh_hosts
WHERE organisation_id = $1
ORDER BY name ASC;
`

// ListSSHHosts returns the organisation's SSH hosts ordered by name.
func ListSSHHosts(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]types.SSHHost, error) {

	rows, err := db.QueryContext(ctx, listSSHHostsQuery, organisationId)
	if err != nil {
		return nil, fmt.Errorf("listing ssh hosts: %w", err)
	}
	defer rows.Close()

	hosts := []types.SSHHost{}
	for rows.Next() {
		host, err := scanSSHHost(rows)
		if err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, rows.Err()
}

const deleteSSHHostQuery = `
DELETE FROM ssh_hosts WHERE id = $1 AND organisation_id = $2;
`

// DeleteSSHHost removes an SSH host from the organisation.
func DeleteSSHHost(ctx context.Context, db *sql.DB, id uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.ExecContext(ctx, deleteSSHHostQuery, id, organisationId)
	if err != nil {
		return fmt.Errorf("deleting ssh host: %w", err)
	}
	return nil
}

func marshalFacts(facts map[string]string) ([]byte, error) {
	if facts == nil {
		facts = map[string]string{}
	}
	return json.Marshal(facts)
}

func scanSSHHost(row rowScanner) (types.SSHHost, error) {

	var host types.SSHHost
	var facts []byte

	err := row.Scan(
		&host.Id,
		&host.OrganisationId,
		&host.Name,
		&host.Address,
		&host.User,
		&host.Port,
		&facts,
		&host.CreatedAt,
		&host.UpdatedAt,
	)
	if err != nil {
		return types.SSHHost{}, err
	}

	if len(facts) > 0 {
		if err := json.Unmarshal(facts, &host.Facts); err != nil {
			return types.SSHHost{}, err
		}
	}
	return host, nil
}

const listAllSSHHostsQuery = `
SELECT id, organisation_id, name, address, ssh_user, port, facts, created_at, updated_at
FROM ssh_hosts
ORDER BY organisation_id, name ASC;
`

// ListAllSSHHosts returns every organisation's SSH hosts, for the drift sweep.
//
// Deliberately not org-scoped, unlike every read a request can reach: this one is
// called by the controlplane's own sweep, which has no caller and no organisation
// of its own, and scoping it would mean listing organisations first and querying
// per organisation - the N+1 the drift check's config cache exists to avoid. Each
// host carries its organisation, and the converge that follows renders through
// that organisation's profiles, so the boundary is kept where the state is
// computed rather than here.
//
// There is no handler that calls this, and there must not be: an operator reading
// their fleet reads ListSSHHosts.
func ListAllSSHHosts(ctx context.Context, db *sql.DB) ([]types.SSHHost, error) {

	rows, err := db.QueryContext(ctx, listAllSSHHostsQuery)
	if err != nil {
		return nil, fmt.Errorf("listing every ssh host: %w", err)
	}
	defer rows.Close()

	hosts := []types.SSHHost{}
	for rows.Next() {
		host, err := scanSSHHost(rows)
		if err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, rows.Err()
}
