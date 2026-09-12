package queries

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const createTeamQuery = `
INSERT INTO teams (organisation_id, name) VALUES ($1, $2) RETURNING id;
`

// CreateTeam inserts a team into the organisation and returns its id.
func CreateTeam(ctx context.Context, db *sql.DB, organisationId uuid.UUID, name string) (uuid.UUID, error) {

	var id uuid.UUID
	err := db.QueryRowContext(ctx, createTeamQuery, organisationId, name).Scan(&id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("creating team: %w", err)
	}

	return id, nil
}

// ListTeams returns one page of the org's teams matching an optional name
// search, plus the total match count.
func ListTeams(ctx context.Context, db *sql.DB, organisationId uuid.UUID, search string, limit, offset int) ([]types.Team, int, error) {

	where := "WHERE t.organisation_id = $1"
	args := []any{organisationId}
	if search != "" {
		args = append(args, "%"+search+"%")
		where += " AND t.name ILIKE $2"
	}

	countQuery := "SELECT COUNT(*) FROM teams t " + where

	var total int
	err := db.QueryRowContext(ctx, countQuery, args...).Scan(&total)
	if err != nil {
		return nil, 0, fmt.Errorf("counting teams: %w", err)
	}

	args = append(args, limit, offset)
	query := fmt.Sprintf(`SELECT t.id, t.organisation_id, t.name,
		(SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id), t.created_at
		FROM teams t %s ORDER BY t.name LIMIT $%d OFFSET $%d`, where, len(args)-1, len(args))

	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, 0, fmt.Errorf("fetching teams: %w", err)
	}
	defer rows.Close()

	teams := []types.Team{}
	for rows.Next() {
		var team types.Team
		err = rows.Scan(
			&team.Id,
			&team.OrganisationId,
			&team.Name,
			&team.MemberCount,
			&team.CreatedAt,
		)
		if err != nil {
			return nil, 0, fmt.Errorf("scanning team: %w", err)
		}
		teams = append(teams, team)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("reading teams: %w", err)
	}

	return teams, total, nil
}

const renameTeamQuery = `UPDATE teams SET name = $3 WHERE id = $1 AND organisation_id = $2;`

// RenameTeam updates a team's name, scoped to the organisation.
func RenameTeam(ctx context.Context, db *sql.DB, teamId uuid.UUID, organisationId uuid.UUID, name string) error {

	_, err := db.ExecContext(ctx, renameTeamQuery, teamId, organisationId, name)
	if err != nil {
		return fmt.Errorf("renaming team: %w", err)
	}
	return nil
}

const deleteTeamQuery = `DELETE FROM teams WHERE id = $1 AND organisation_id = $2;`

// DeleteTeam removes a team, scoped to the organisation.
func DeleteTeam(ctx context.Context, db *sql.DB, teamId uuid.UUID, organisationId uuid.UUID) error {

	_, err := db.ExecContext(ctx, deleteTeamQuery, teamId, organisationId)
	if err != nil {
		return fmt.Errorf("deleting team: %w", err)
	}
	return nil
}

const teamInOrgQuery = `SELECT EXISTS(SELECT 1 FROM teams WHERE id = $1 AND organisation_id = $2);`

// TeamInOrg reports whether the team belongs to the organisation.
func TeamInOrg(ctx context.Context, db *sql.DB, teamId uuid.UUID, organisationId uuid.UUID) (bool, error) {

	var exists bool
	err := db.QueryRowContext(ctx, teamInOrgQuery, teamId, organisationId).Scan(&exists)
	return exists, err
}

const addTeamMemberQuery = `
INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING;
`

// AddTeamMember adds a user to a team; adding an existing member is a no-op.
func AddTeamMember(ctx context.Context, db *sql.DB, teamId uuid.UUID, userId uuid.UUID) error {

	_, err := db.ExecContext(ctx, addTeamMemberQuery, teamId, userId)
	if err != nil {
		return fmt.Errorf("adding team member: %w", err)
	}
	return nil
}

const isTeamMemberQuery = `SELECT EXISTS(SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2);`

// IsTeamMember reports whether the user is a member of the team.
func IsTeamMember(ctx context.Context, db *sql.DB, teamId uuid.UUID, userId uuid.UUID) (bool, error) {

	var exists bool
	err := db.QueryRowContext(ctx, isTeamMemberQuery, teamId, userId).Scan(&exists)
	return exists, err
}

const removeTeamMemberQuery = `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2;`

// RemoveTeamMember removes a user from a team.
func RemoveTeamMember(ctx context.Context, db *sql.DB, teamId uuid.UUID, userId uuid.UUID) error {

	_, err := db.ExecContext(ctx, removeTeamMemberQuery, teamId, userId)
	if err != nil {
		return fmt.Errorf("removing team member: %w", err)
	}
	return nil
}

const listTeamMembersQuery = `
SELECT u.id, u.email, COALESCE(u.first_name, ''), COALESCE(u.last_name, ''), u.role
FROM team_members tm
JOIN users u ON u.id = tm.user_id
WHERE tm.team_id = $1
ORDER BY u.email;
`

// ListTeamMembers returns the team's members ordered by email.
func ListTeamMembers(ctx context.Context, db *sql.DB, teamId uuid.UUID) ([]types.TeamMember, error) {

	rows, err := db.QueryContext(ctx, listTeamMembersQuery, teamId)
	if err != nil {
		return nil, fmt.Errorf("fetching team members: %w", err)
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
		)
		if err != nil {
			return nil, fmt.Errorf("scanning team member: %w", err)
		}
		members = append(members, member)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading team members: %w", err)
	}

	return members, nil
}
