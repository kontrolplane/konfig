package queries

import (
	"database/sql"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

const getAgentTeamsQuery = `
SELECT t.id, t.name
FROM agent_teams at
JOIN teams t ON t.id = at.team_id
WHERE at.agent_id = $1
ORDER BY t.name;
`

// GetAgentTeams returns the teams the agent is attached to.
func GetAgentTeams(db *sql.DB, agentId string) ([]types.AgentTeam, error) {

	rows, err := db.Query(getAgentTeamsQuery, agentId)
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

	return teams, nil
}

const listTeamAgentIDsQuery = `
SELECT at.agent_id
FROM agent_teams at
JOIN teams t ON t.id = at.team_id
WHERE at.team_id = $1 AND t.organisation_id = $2;
`

// ListTeamAgentIDs returns the ids of agents attached to the team, scoped to the
// organisation so a foreign team id yields nothing.
func ListTeamAgentIDs(db *sql.DB, teamId uuid.UUID, organisationId uuid.UUID) ([]string, error) {

	rows, err := db.Query(listTeamAgentIDsQuery, teamId, organisationId)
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

	return ids, nil
}

const deleteAgentTeamsQuery = `DELETE FROM agent_teams WHERE agent_id = $1;`

const insertAgentTeamQuery = `
INSERT INTO agent_teams (
    agent_id,
    team_id
)
SELECT $1, $2
WHERE EXISTS (SELECT 1 FROM teams WHERE id = $2 AND organisation_id = $3)
ON CONFLICT DO NOTHING;
`

// SetAgentTeams replaces the agent's team attachments with the given team ids,
// inside a transaction. Only teams belonging to the given organisation are
// attached; foreign team ids are silently skipped.
func SetAgentTeams(db *sql.DB, agentId string, teamIds []uuid.UUID, organisationId uuid.UUID) error {

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.Exec(deleteAgentTeamsQuery, agentId)
	if err != nil {
		return fmt.Errorf("clearing agent teams: %w", err)
	}

	for _, teamId := range teamIds {
		_, err = tx.Exec(insertAgentTeamQuery, agentId, teamId, organisationId)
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
