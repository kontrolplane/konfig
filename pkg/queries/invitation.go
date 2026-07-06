package queries

import (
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
	InvitedByUserID uuid.UUID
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
func CreateInvitation(db *sql.DB, args CreateInvitationParams) (types.Invitation, error) {

	var id uuid.UUID
	err := db.QueryRow(createInvitationQuery,
		args.OrganisationId, args.Email, args.Role, args.TeamId, args.Token, args.InvitedByUserID, args.ExpiresAt,
	).Scan(&id)
	if err != nil {
		return types.Invitation{}, fmt.Errorf("creating invitation: %w", err)
	}

	return GetInvitationByToken(db, args.Token)
}

// ListInvitations returns one page of the org's pending invitations matching an
// optional email search, plus the total match count.
func ListInvitations(db *sql.DB, organisationId uuid.UUID, search string, limit, offset int) ([]types.Invitation, int, error) {

	where := "WHERE i.organisation_id = $1 AND i.status = 'pending'"
	args := []any{organisationId}
	if search != "" {
		args = append(args, "%"+search+"%")
		where += " AND i.email ILIKE $2"
	}

	countQuery := "SELECT COUNT(*) FROM invitations i " + where

	var total int
	err := db.QueryRow(countQuery, args...).Scan(&total)
	if err != nil {
		return nil, 0, fmt.Errorf("counting invitations: %w", err)
	}

	args = append(args, limit, offset)
	query := fmt.Sprintf(`SELECT `+invitationColumns+`
		FROM invitations i
		LEFT JOIN organisations o ON o.id = i.organisation_id
		LEFT JOIN teams t ON t.id = i.team_id
		%s ORDER BY i.created_at DESC LIMIT $%d OFFSET $%d`, where, len(args)-1, len(args))

	rows, err := db.Query(query, args...)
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
func GetInvitationByToken(db *sql.DB, token string) (types.Invitation, error) {

	row := db.QueryRow(getInvitationByTokenQuery, token)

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
func RevokeInvitation(db *sql.DB, invitationId uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.Exec(revokeInvitationQuery, invitationId, organisationId)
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

const deleteOrganisationInvitationsQuery = `DELETE FROM invitations WHERE organisation_id = $1`

const deleteOrganisationTeamsQuery = `DELETE FROM teams WHERE organisation_id = $1`

const deleteOrganisationQuery = `DELETE FROM organisations WHERE id = $1`

// AcceptInvitation reassigns the user to the inviting org (single-org model),
// enforcing the last-owner rule, optionally joining a team, and cleaning up the
// user's previous org if it is left empty. Returns the accepted invitation.
//
// ponytail: konfig has no clusters table, so the emptiness checks the
// kontrolplane version ran against clusters are dropped here; an org is disposed
// once its last member leaves.
func AcceptInvitation(db *sql.DB, token string, userId uuid.UUID) (types.Invitation, error) {

	tx, err := db.Begin()
	if err != nil {
		return types.Invitation{}, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRow(lockInvitationByTokenQuery, token)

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
	err = tx.QueryRow(getUserOrganisationAndRoleQuery, userId).Scan(&oldOrganisationId, &role)
	if err != nil {
		return types.Invitation{}, err
	}
	if oldOrganisationId == invitation.OrganisationId {
		return types.Invitation{}, fmt.Errorf("you are already a member of this organisation")
	}

	// Single-org rule: a last owner can't abandon a non-empty org.
	if role == types.RoleOwner {
		var otherOwners int
		tx.QueryRow(countOtherOrganisationOwnersQuery, oldOrganisationId, userId).Scan(&otherOwners)
		if otherOwners == 0 {
			var otherMembers int
			tx.QueryRow(countOtherOrganisationMembersQuery, oldOrganisationId, userId).Scan(&otherMembers)
			if otherMembers > 0 {
				return types.Invitation{}, fmt.Errorf("you are the last owner of a non-empty organisation; transfer ownership or remove its members before joining another")
			}
		}
	}

	_, err = tx.Exec(removeFromOrgTeamsQuery, userId, oldOrganisationId)
	if err != nil {
		return types.Invitation{}, err
	}

	_, err = tx.Exec(reassignUserQuery, userId, invitation.OrganisationId, invitation.Role)
	if err != nil {
		return types.Invitation{}, err
	}

	if invitation.TeamId != nil {
		_, err = tx.Exec(addTeamMemberQuery, *invitation.TeamId, userId)
		if err != nil {
			return types.Invitation{}, err
		}
	}

	_, err = tx.Exec(markInvitationAcceptedQuery, invitation.Id)
	if err != nil {
		return types.Invitation{}, err
	}

	// Dispose of the previous org if it is now empty.
	var remaining int
	tx.QueryRow(countOrganisationUsersQuery, oldOrganisationId).Scan(&remaining)
	if remaining == 0 {
		tx.Exec(deleteOrganisationInvitationsQuery, oldOrganisationId)
		tx.Exec(deleteOrganisationTeamsQuery, oldOrganisationId)
		tx.Exec(deleteOrganisationQuery, oldOrganisationId)
	}

	err = tx.Commit()
	if err != nil {
		return types.Invitation{}, err
	}

	return invitation, nil
}
