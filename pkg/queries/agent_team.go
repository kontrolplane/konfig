package queries

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const getAgentTeamsQuery = `
SELECT t.id, t.name
FROM agent_teams at
JOIN teams t ON t.id = at.team_id
WHERE at.agent_id = $1 AND t.organisation_id = $2
ORDER BY t.name;
`

// GetAgentTeams returns the teams the agent is attached to, scoped to the
// organisation so an agent id from another tenant yields nothing rather than
// that tenant's team names.
func GetAgentTeams(ctx context.Context, db *sql.DB, agentId string, organisationId uuid.UUID) ([]types.AgentTeam, error) {

	rows, err := db.QueryContext(ctx, getAgentTeamsQuery, agentId, organisationId)
	if err != nil {
		return nil, fmt.Errorf("fetching agent teams: %w", err)
	}
	defer rows.Close()

	teams := []types.AgentTeam{}
	for rows.Next() {
		var team types.AgentTeam
		err = rows.Scan(
			&team.Id,
			&team.Name,
		)
		if err != nil {
			return nil, fmt.Errorf("scanning agent team: %w", err)
		}
		teams = append(teams, team)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading agent teams: %w", err)
	}

	return teams, nil
}

const listTeamAgentIdsQuery = `
SELECT at.agent_id
FROM agent_teams at
JOIN teams t ON t.id = at.team_id
WHERE at.team_id = $1 AND t.organisation_id = $2;
`

// ListTeamAgentIds returns the ids of agents attached to the team, scoped to the
// organisation so a foreign team id yields nothing.
func ListTeamAgentIds(ctx context.Context, db *sql.DB, teamId uuid.UUID, organisationId uuid.UUID) ([]string, error) {

	rows, err := db.QueryContext(ctx, listTeamAgentIdsQuery, teamId, organisationId)
	if err != nil {
		return nil, fmt.Errorf("fetching team agents: %w", err)
	}
	defer rows.Close()

	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scanning team agent: %w", err)
		}
		ids = append(ids, id)
	}
	// A short read here silently under-targets a fan-out: these ids are the
	// hosts a team-scoped run reaches, so ending early on a connection reset
	// would run the command on some of the team and report success.
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading team agents: %w", err)
	}

	return ids, nil
}

// Scoped to the caller's organisation: the insert below already refused a
// foreign team, but the clear that precedes it did not, so a request naming
// another tenant's agent detached it from every team it had.
const deleteAgentTeamsQuery = `
DELETE FROM agent_teams
WHERE agent_id = $1
  AND team_id IN (SELECT id FROM teams WHERE organisation_id = $2);`

const insertAgentTeamQuery = `
INSERT INTO agent_teams (
    agent_id,
    team_id
)
SELECT $1, $2
WHERE EXISTS (SELECT 1 FROM teams WHERE id = $2 AND organisation_id = $3)
  AND EXISTS (SELECT 1 FROM agents WHERE id = $1 AND organisation_id = $3)
ON CONFLICT DO NOTHING;
`

// SetAgentTeams replaces the agent's team attachments with the given team ids,
// inside a transaction. Only teams belonging to the given organisation are
// attached; foreign team ids are silently skipped.
func SetAgentTeams(ctx context.Context, db *sql.DB, agentId string, teamIds []uuid.UUID, organisationId uuid.UUID) error {

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, deleteAgentTeamsQuery, agentId, organisationId)
	if err != nil {
		return fmt.Errorf("clearing agent teams: %w", err)
	}

	for _, teamId := range teamIds {
		_, err = tx.ExecContext(ctx, insertAgentTeamQuery, agentId, teamId, organisationId)
		if err != nil {
			return fmt.Errorf("attaching agent team: %w", err)
		}
	}

	err = tx.Commit()
	if err != nil {
		return err
	}

	return nil
}
