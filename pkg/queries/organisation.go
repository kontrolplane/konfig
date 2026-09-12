package queries

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const createOrganisationQuery = `
INSERT INTO organisations (
    name,
    agent_token
) VALUES ($1, $2)
RETURNING id;
`

const agentTokenClaimedQuery = `
SELECT EXISTS (SELECT 1 FROM organisations WHERE agent_token = $1);
`

// enrolmentTokenFor picks the agent enrolment token a new organisation is
// created with. Every organisation gets one, so it can enrol agents without an
// operator generating a token first. A configured AGENT_ENROLMENT_TOKEN is
// handed to the first organisation to ask for it (that is how a compose stack
// wires its agents to the organisation created on first login), and every other
// organisation gets its own random token, since a token identifies exactly one
// organisation.
func enrolmentTokenFor(ctx context.Context, tx *sql.Tx, configured string) (string, error) {

	if configured != "" {
		var claimed bool
		if err := tx.QueryRowContext(ctx, agentTokenClaimedQuery, configured).Scan(&claimed); err != nil {
			return "", fmt.Errorf("checking configured agent token: %w", err)
		}
		if !claimed {
			return configured, nil
		}
	}

	return randomToken()
}

// provisionPersonalOrg creates an organisation and its "default" team inside a
// transaction. Used on first OAuth login and when a member is ejected from an org.
func provisionPersonalOrg(ctx context.Context, tx *sql.Tx, name string, agentToken string) (organisationId uuid.UUID, teamId uuid.UUID, err error) {

	err = tx.QueryRowContext(ctx, createOrganisationQuery, name, agentToken).Scan(&organisationId)
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}

	err = tx.QueryRowContext(ctx, createTeamQuery, organisationId, "default").Scan(&teamId)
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
//
// enrolmentToken is the configured AGENT_ENROLMENT_TOKEN, or empty: see
// enrolmentTokenFor for how a new organisation's token is chosen.
func FindOrCreateOAuthUser(
	ctx context.Context,
	db *sql.DB,
	provider string,
	providerUserId string,
	email string,
	name string,
	avatarURL string,
	enrolmentToken string,
) (organisationId uuid.UUID, userId uuid.UUID, err error) {

	err = db.QueryRowContext(ctx, fetchUserByProviderQuery, provider, providerUserId).Scan(&userId, &organisationId)
	if err == nil {
		return organisationId, userId, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return uuid.Nil, uuid.Nil, fmt.Errorf("looking up oauth user: %w", err)
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	organisationName := name
	if organisationName == "" {
		organisationName = email
	}

	agentToken, err := enrolmentTokenFor(ctx, tx, enrolmentToken)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("issuing agent token: %w", err)
	}

	organisationId, teamId, err := provisionPersonalOrg(ctx, tx, organisationName, agentToken)
	if err != nil {
		return uuid.Nil, uuid.Nil, fmt.Errorf("provisioning organisation: %w", err)
	}

	err = tx.QueryRowContext(ctx, createOAuthUserQuery,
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

	_, err = tx.ExecContext(ctx, addTeamMemberQuery, teamId, userId)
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
func GetOrganisationMembers(ctx context.Context, db *sql.DB, organisationId uuid.UUID, search string, limit, offset int) ([]types.TeamMember, int, error) {

	where := "WHERE organisation_id = $1"
	args := []any{organisationId}
	if search != "" {
		args = append(args, "%"+search+"%")
		where += " AND (email ILIKE $2 OR first_name ILIKE $2 OR last_name ILIKE $2)"
	}

	countQuery := "SELECT COUNT(*) FROM users " + where

	var total int
	err := db.QueryRowContext(ctx, countQuery, args...).Scan(&total)
	if err != nil {
		return nil, 0, fmt.Errorf("counting members: %w", err)
	}

	args = append(args, limit, offset)
	query := fmt.Sprintf(`SELECT id, email, COALESCE(first_name, ''), COALESCE(last_name, ''), role, COALESCE(avatar, '')
		FROM users %s ORDER BY email LIMIT $%d OFFSET $%d`, where, len(args)-1, len(args))

	rows, err := db.QueryContext(ctx, query, args...)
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
	// An owner reads this list to decide who still has access, so a read that
	// ends early must not look like an organisation with fewer people in it.
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("reading organisation members: %w", err)
	}

	return members, total, nil
}

const countOtherOwnersQuery = `
SELECT COUNT(*) FROM users WHERE organisation_id = $1 AND role = 'owner' AND id != $2;
`

// CountOtherOwners returns how many owners the organisation has besides the
// given user, for last-owner checks.
func CountOtherOwners(ctx context.Context, db *sql.DB, organisationId uuid.UUID, excludeUser uuid.UUID) (int, error) {

	var count int
	err := db.QueryRowContext(ctx, countOtherOwnersQuery, organisationId, excludeUser).Scan(&count)
	return count, err
}

const updateMemberRoleQuery = `
UPDATE users SET role = $3 WHERE id = $1 AND organisation_id = $2;
`

// UpdateMemberRole sets a member's role, scoped to the organisation.
func UpdateMemberRole(ctx context.Context, db *sql.DB, memberId uuid.UUID, organisationId uuid.UUID, role string) error {

	_, err := db.ExecContext(ctx, updateMemberRoleQuery, memberId, organisationId, role)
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
//
// The spun-off organisation gets its own token: a configured
// AGENT_ENROLMENT_TOKEN belongs to the deployment's own organisation, not
// to one created by ejecting a member.
func EjectMember(ctx context.Context, db *sql.DB, organisationId uuid.UUID, memberId uuid.UUID) error {

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var email string
	err = tx.QueryRowContext(ctx, memberEmailQuery, memberId, organisationId).Scan(&email)
	if err != nil {
		return err
	}

	spunOffToken, err := randomToken()
	if err != nil {
		return fmt.Errorf("issuing agent token: %w", err)
	}

	newOrganisationId, newTeamId, err := provisionPersonalOrg(ctx, tx, email, spunOffToken)
	if err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, removeFromOrgTeamsQuery, memberId, organisationId)
	if err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, reassignUserQuery, memberId, newOrganisationId, types.RoleOwner)
	if err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, addTeamMemberQuery, newTeamId, memberId)
	if err != nil {
		return err
	}

	err = tx.Commit()
	if err != nil {
		return err
	}

	return nil
}

const claimAgentTokenQuery = `
UPDATE organisations SET agent_token = $1, updated_at = CURRENT_TIMESTAMP
WHERE id = (
    SELECT id FROM organisations
    WHERE agent_token IS NULL OR agent_token = ''
    ORDER BY created_at
    LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM organisations WHERE agent_token = $1)
RETURNING name;
`

// ClaimAgentEnrolmentToken hands the configured AGENT_ENROLMENT_TOKEN to an
// organisation that has none, and reports which one took it. It is a no-op once
// some organisation holds the token, so it is safe to call on every startup and
// poll: the token stays where it landed, and regenerating one in the console is
// never fought over.
//
// New organisations are issued a token as they are created, so the only
// token-less rows are ones created before that was true, which is exactly the
// case this closes, so an existing deployment picks the configured token up
// without an operator visiting the console.
func ClaimAgentEnrolmentToken(ctx context.Context, db *sql.DB, token string) (string, bool, error) {

	if token == "" {
		return "", false, nil
	}

	var organisation string
	err := db.QueryRowContext(ctx, claimAgentTokenQuery, token).Scan(&organisation)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("claiming agent enrolment token: %w", err)
	}

	return organisation, true, nil
}
