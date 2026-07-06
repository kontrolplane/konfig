package queries

import (
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const createOrganisationQuery = `
INSERT INTO organisations (
    name
) VALUES ($1)
RETURNING id;
`

// provisionPersonalOrg creates an organisation and its "default" team inside a
// transaction. Used on first OAuth login and when a member is ejected from an org.
func provisionPersonalOrg(tx *sql.Tx, name string) (organisationId uuid.UUID, teamId uuid.UUID, err error) {

	err = tx.QueryRow(createOrganisationQuery, name).Scan(&organisationId)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}

	err = tx.QueryRow(createTeamQuery, organisationId, "default").Scan(&teamId)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}

	return organisationId, teamId, nil
}

const fetchUserByProviderQuery = `
SELECT id, organisation_id
FROM users
WHERE provider = $1 AND provider_user_id = $2
LIMIT 1;
`

const createOAuthUserQuery = `
INSERT INTO users (
    organisation_id,
    email,
    first_name,
    provider,
    provider_user_id,
    avatar
) VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id;
`

// FindOrCreateOAuthUser returns the ids for a user identified by their OAuth
// provider identity. On first login it provisions a personal organisation, a
// default team, and the user (as owner) in a single transaction.
func FindOrCreateOAuthUser(
	db *sql.DB,
	provider string,
	providerUserId string,
	email string,
	name string,
	avatarURL string,
) (organisationId uuid.UUID, userId uuid.UUID, err error) {

	err = db.QueryRow(fetchUserByProviderQuery, provider, providerUserId).Scan(&userId, &organisationId)
	if err == nil {
		return organisationId, userId, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return uuid.Nil, uuid.Nil, fmt.Errorf("looking up oauth user: %w", err)
	}

	tx, err := db.Begin()
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	organisationName := name
	if organisationName == "" {
		organisationName = email
	}

	organisationId, teamId, err := provisionPersonalOrg(tx, organisationName)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("provisioning organisation: %w", err)
	}

	err = tx.QueryRow(createOAuthUserQuery,
		organisationId,
		email,
		name,
		provider,
		providerUserId,
		avatarURL,
	).Scan(&userId)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("inserting user: %w", err)
	}

	_, err = tx.Exec(addTeamMemberQuery, teamId, userId)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("adding user to default team: %w", err)
	}

	err = tx.Commit()
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("commit transaction: %w", err)
	}

	return organisationId, userId, nil
}

// GetOrganisationMembers returns one page of the org's members matching an
// optional search (email / name), plus the total match count.
func GetOrganisationMembers(db *sql.DB, organisationId uuid.UUID, search string, limit, offset int) ([]types.TeamMember, int, error) {

	where := "WHERE organisation_id = $1"
	args := []any{organisationId}
	if search != "" {
		args = append(args, "%"+search+"%")
		where += " AND (email ILIKE $2 OR first_name ILIKE $2 OR last_name ILIKE $2)"
	}

	countQuery := "SELECT COUNT(*) FROM users " + where

	var total int
	err := db.QueryRow(countQuery, args...).Scan(&total)
	if err != nil {
		return nil, 0, fmt.Errorf("counting members: %w", err)
	}

	args = append(args, limit, offset)
	query := fmt.Sprintf(`SELECT id, email, COALESCE(first_name, ''), COALESCE(last_name, ''), role, COALESCE(avatar, '')
		FROM users %s ORDER BY email LIMIT $%d OFFSET $%d`, where, len(args)-1, len(args))

	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, 0, fmt.Errorf("fetching members: %w", err)
	}
	defer rows.Close()

	members := []types.TeamMember{}
	for rows.Next() {
		var member types.TeamMember
		err = rows.Scan(
			&member.UserId,
			&member.Email,
			&member.FirstName,
			&member.LastName,
			&member.Role,
			&member.Avatar,
		)
		if err != nil {
			return nil, 0, fmt.Errorf("scanning member: %w", err)
		}
		members = append(members, member)
	}

	return members, total, nil
}

const countOtherOwnersQuery = `
SELECT COUNT(*) FROM users WHERE organisation_id = $1 AND role = 'owner' AND id != $2;
`

// CountOtherOwners returns how many owners the organisation has besides the
// given user, for last-owner checks.
func CountOtherOwners(db *sql.DB, organisationId uuid.UUID, excludeUser uuid.UUID) (int, error) {

	var count int
	err := db.QueryRow(countOtherOwnersQuery, organisationId, excludeUser).Scan(&count)
	return count, err
}

const updateMemberRoleQuery = `
UPDATE users SET role = $3 WHERE id = $1 AND organisation_id = $2;
`

// UpdateMemberRole sets a member's role, scoped to the organisation.
func UpdateMemberRole(db *sql.DB, memberId uuid.UUID, organisationId uuid.UUID, role string) error {

	_, err := db.Exec(updateMemberRoleQuery, memberId, organisationId, role)
	if err != nil {
		return fmt.Errorf("updating member role: %w", err)
	}
	return nil
}

const memberEmailQuery = `SELECT email FROM users WHERE id = $1 AND organisation_id = $2 LIMIT 1;`
const reassignUserQuery = `UPDATE users SET organisation_id = $2, role = $3 WHERE id = $1;`
const removeFromOrgTeamsQuery = `
DELETE FROM team_members
WHERE user_id = $1 AND team_id IN (SELECT id FROM teams WHERE organisation_id = $2);
`

// EjectMember removes a member from an org by reassigning them to a fresh personal
// organisation (as owner) and dropping their memberships in the old org's teams.
func EjectMember(db *sql.DB, organisationId uuid.UUID, memberId uuid.UUID) error {

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var email string
	err = tx.QueryRow(memberEmailQuery, memberId, organisationId).Scan(&email)
	if err != nil {
		return err
	}

	newOrganisationId, newTeamId, err := provisionPersonalOrg(tx, email)
	if err != nil {
		return err
	}

	_, err = tx.Exec(removeFromOrgTeamsQuery, memberId, organisationId)
	if err != nil {
		return err
	}

	_, err = tx.Exec(reassignUserQuery, memberId, newOrganisationId, types.RoleOwner)
	if err != nil {
		return err
	}

	_, err = tx.Exec(addTeamMemberQuery, newTeamId, memberId)
	if err != nil {
		return err
	}

	err = tx.Commit()
	if err != nil {
		return err
	}

	return nil
}
