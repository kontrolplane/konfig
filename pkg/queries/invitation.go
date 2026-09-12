package queries

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// CreateInvitationParams carries the fields needed to insert an invitation.
type CreateInvitationParams struct {
	OrganisationId  uuid.UUID
	Email           string
	Role            string
	TeamId          *uuid.UUID
	Token           string
	InvitedByUserId uuid.UUID
	ExpiresAt       time.Time
}

const invitationColumns = `
i.id, i.organisation_id, COALESCE(o.name, ''), i.email, i.role,
i.team_id, COALESCE(t.name, ''), i.token, i.status, i.created_at, i.expires_at
`

func scanInvitation(row rowScanner) (types.Invitation, error) {

	var invitation types.Invitation
	err := row.Scan(
		&invitation.Id,
		&invitation.OrganisationId,
		&invitation.OrganisationName,
		&invitation.Email,
		&invitation.Role,
		&invitation.TeamId,
		&invitation.TeamName,
		&invitation.Token,
		&invitation.Status,
		&invitation.CreatedAt,
		&invitation.ExpiresAt,
	)
	return invitation, err
}

// rowScanner is the shared Scan surface of *sql.Row and *sql.Rows.
type rowScanner interface {
	Scan(dest ...any) error
}

const createInvitationQuery = `
INSERT INTO invitations (
    organisation_id,
    email,
    role,
    team_id,
    token,
    invited_by_user_id,
    expires_at
) VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING id;
`

// CreateInvitation inserts a pending invitation and returns it (resolved by its
// token, with the organisation and team names joined in).
func CreateInvitation(ctx context.Context, db *sql.DB, args CreateInvitationParams) (types.Invitation, error) {

	var id uuid.UUID
	err := db.QueryRowContext(ctx, createInvitationQuery,
		args.OrganisationId, args.Email, args.Role, args.TeamId, args.Token, args.InvitedByUserId, args.ExpiresAt,
	).Scan(&id)
	if err != nil {
		return types.Invitation{}, fmt.Errorf("creating invitation: %w", err)
	}

	return GetInvitationByToken(ctx, db, args.Token)
}

// ListInvitations returns one page of the org's pending invitations matching an
// optional email search, plus the total match count.
func ListInvitations(ctx context.Context, db *sql.DB, organisationId uuid.UUID, search string, limit, offset int) ([]types.Invitation, int, error) {

	where := "WHERE i.organisation_id = $1 AND i.status = 'pending'"
	args := []any{organisationId}
	if search != "" {
		args = append(args, "%"+search+"%")
		where += " AND i.email ILIKE $2"
	}

	countQuery := "SELECT COUNT(*) FROM invitations i " + where

	var total int
	err := db.QueryRowContext(ctx, countQuery, args...).Scan(&total)
	if err != nil {
		return nil, 0, fmt.Errorf("counting invitations: %w", err)
	}

	args = append(args, limit, offset)
	query := fmt.Sprintf(`SELECT `+invitationColumns+`
		FROM invitations i
		LEFT JOIN organisations o ON o.id = i.organisation_id
		LEFT JOIN teams t ON t.id = i.team_id
		%s ORDER BY i.created_at DESC LIMIT $%d OFFSET $%d`, where, len(args)-1, len(args))

	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, 0, fmt.Errorf("fetching invitations: %w", err)
	}
	defer rows.Close()

	invitations := []types.Invitation{}
	for rows.Next() {
		invitation, err := scanInvitation(rows)
		if err != nil {
			return nil, 0, fmt.Errorf("scanning invitation: %w", err)
		}
		invitations = append(invitations, invitation)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("reading invitations: %w", err)
	}

	return invitations, total, nil
}

var getInvitationByTokenQuery = `
SELECT ` + invitationColumns + `
FROM invitations i
LEFT JOIN organisations o ON o.id = i.organisation_id
LEFT JOIN teams t ON t.id = i.team_id
WHERE i.token = $1
LIMIT 1;
`

// GetInvitationByToken returns the invitation with the given token, with the
// organisation and team names joined in. ErrNoRows passes through unwrapped so
// the caller can 404.
func GetInvitationByToken(ctx context.Context, db *sql.DB, token string) (types.Invitation, error) {

	row := db.QueryRowContext(ctx, getInvitationByTokenQuery, token)

	invitation, err := scanInvitation(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return types.Invitation{}, err
		}
		return types.Invitation{}, fmt.Errorf("fetching invitation: %w", err)
	}

	return invitation, nil
}

const revokeInvitationQuery = `
UPDATE invitations SET status = 'revoked' WHERE id = $1 AND organisation_id = $2 AND status = 'pending';
`

// RevokeInvitation marks a pending invitation as revoked, scoped to the
// organisation.
func RevokeInvitation(ctx context.Context, db *sql.DB, invitationId uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.ExecContext(ctx, revokeInvitationQuery, invitationId, organisationId)
	if err != nil {
		return fmt.Errorf("revoking invitation: %w", err)
	}
	return nil
}

const lockInvitationByTokenQuery = `
SELECT id, organisation_id, '', email, role, team_id, '', token, status, created_at, expires_at
FROM invitations WHERE token = $1 FOR UPDATE`

const getUserOrganisationAndRoleQuery = `SELECT organisation_id, role FROM users WHERE id = $1`

const countOtherOrganisationOwnersQuery = `SELECT COUNT(*) FROM users WHERE organisation_id = $1 AND role = 'owner' AND id != $2`

const countOtherOrganisationMembersQuery = `SELECT COUNT(*) FROM users WHERE organisation_id = $1 AND id != $2`

const countOrganisationUsersQuery = `SELECT COUNT(*) FROM users WHERE organisation_id = $1`

const markInvitationAcceptedQuery = `UPDATE invitations SET status = 'accepted' WHERE id = $1`

// The invitations and teams this used to delete by hand now go with the
// organisation through the cascades added in 0024.
const deleteOrganisationQuery = `DELETE FROM organisations WHERE id = $1`

// AcceptInvitation reassigns the user to the inviting org (single-org model),
// enforcing the last-owner rule, optionally joining a team, and cleaning up the
// user's previous org if it is left empty. Returns the accepted invitation.
//
// note: konfig has no clusters table, so the emptiness checks the
// kontrolplane version ran against clusters are dropped here; an org is disposed
// once its last member leaves.
//
// Single-org rule: a last owner can't abandon a non-empty org. Dispose of
// the previous org if it is now empty.
func AcceptInvitation(ctx context.Context, db *sql.DB, token string, userId uuid.UUID) (types.Invitation, error) {

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return types.Invitation{}, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, lockInvitationByTokenQuery, token)

	var invitation types.Invitation
	err = row.Scan(
		&invitation.Id,
		&invitation.OrganisationId,
		&invitation.OrganisationName,
		&invitation.Email,
		&invitation.Role,
		&invitation.TeamId,
		&invitation.TeamName,
		&invitation.Token,
		&invitation.Status,
		&invitation.CreatedAt,
		&invitation.ExpiresAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return types.Invitation{}, fmt.Errorf("invitation not found")
		}
		return types.Invitation{}, err
	}

	if invitation.Status != "pending" {
		return types.Invitation{}, fmt.Errorf("invitation is no longer valid")
	}
	if invitation.ExpiresAt.Before(time.Now()) {
		return types.Invitation{}, fmt.Errorf("invitation has expired")
	}

	var oldOrganisationId uuid.UUID
	var role string
	err = tx.QueryRowContext(ctx, getUserOrganisationAndRoleQuery, userId).Scan(&oldOrganisationId, &role)
	if err != nil {
		return types.Invitation{}, err
	}
	if oldOrganisationId == invitation.OrganisationId {
		return types.Invitation{}, fmt.Errorf("you are already a member of this organisation")
	}

	// Every count below decides something destructive or something that guards
	// against it, and a discarded Scan error leaves the count at zero - which is
	// the permissive answer in both cases. A failed read here used to mean "no
	// other owners, no other members", letting the last owner walk out of a
	// populated organisation, and then "no users left" a few lines down, which is
	// the value that disposes of it.
	if role == types.RoleOwner {
		var otherOwners int
		if err := tx.QueryRowContext(ctx, countOtherOrganisationOwnersQuery, oldOrganisationId, userId).Scan(&otherOwners); err != nil {
			return types.Invitation{}, fmt.Errorf("counting the other owners of the organisation being left: %w", err)
		}
		if otherOwners == 0 {
			var otherMembers int
			if err := tx.QueryRowContext(ctx, countOtherOrganisationMembersQuery, oldOrganisationId, userId).Scan(&otherMembers); err != nil {
				return types.Invitation{}, fmt.Errorf("counting the other members of the organisation being left: %w", err)
			}
			if otherMembers > 0 {
				return types.Invitation{}, fmt.Errorf("you are the last owner of a non-empty organisation; transfer ownership or remove its members before joining another")
			}
		}
	}

	_, err = tx.ExecContext(ctx, removeFromOrgTeamsQuery, userId, oldOrganisationId)
	if err != nil {
		return types.Invitation{}, err
	}

	_, err = tx.ExecContext(ctx, reassignUserQuery, userId, invitation.OrganisationId, invitation.Role)
	if err != nil {
		return types.Invitation{}, err
	}

	if invitation.TeamId != nil {
		_, err = tx.ExecContext(ctx, addTeamMemberQuery, *invitation.TeamId, userId)
		if err != nil {
			return types.Invitation{}, err
		}
	}

	_, err = tx.ExecContext(ctx, markInvitationAcceptedQuery, invitation.Id)
	if err != nil {
		return types.Invitation{}, err
	}

	// The member who just left was the last one, so the organisation they left
	// has nobody who could ever sign in to it again.
	//
	// This delete could not succeed before 0024. profiles, values, modules,
	// files, reactors, orchestrations, schedules, ssh_hosts, git_sources and
	// org_keys all referenced organisations with no ON DELETE clause, so any
	// organisation that had been pointed at a repository or had ever sealed a
	// secret raised a foreign key violation here - and an error inside a
	// transaction poisons it, so the Commit below failed too and took the whole
	// accept with it. The errors were discarded, which is why it surfaced as a
	// raw driver message on an unrelated action rather than as this.
	//
	// One statement now: the cascades carry invitations, teams, and through teams
	// their memberships, so listing them here again would only be a second place
	// to forget a table.
	var remaining int
	if err := tx.QueryRowContext(ctx, countOrganisationUsersQuery, oldOrganisationId).Scan(&remaining); err != nil {
		return types.Invitation{}, fmt.Errorf("counting the members left in the organisation: %w", err)
	}
	if remaining == 0 {
		if _, err := tx.ExecContext(ctx, deleteOrganisationQuery, oldOrganisationId); err != nil {
			return types.Invitation{}, fmt.Errorf("disposing of the emptied organisation: %w", err)
		}
	}

	err = tx.Commit()
	if err != nil {
		return types.Invitation{}, err
	}

	return invitation, nil
}
