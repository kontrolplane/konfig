package queries

import (
	"database/sql"
	"encoding/json"

	"github.com/kontrolplane/konfig/pkg/types"
)

// SaveDispatchedState records the last state dispatched to an agent so a partial
// converge can diff against it after a controlplane restart.
func SaveDispatchedState(db *sql.DB, agentId string, state types.DesiredState) error {
	resources, err := json.Marshal(state)
	if err != nil {
		return err
	}
	_, err = db.Exec(
		`INSERT INTO dispatched_state (agent_id, state) VALUES ($1, $2)
		 ON CONFLICT (agent_id) DO UPDATE SET state = EXCLUDED.state, updated_at = CURRENT_TIMESTAMP`,
		agentId, resources,
	)
	return err
}

// DeleteDispatchedState forgets an agent's last dispatched state (on deregister).
func DeleteDispatchedState(db *sql.DB, agentId string) error {
	_, err := db.Exec(`DELETE FROM dispatched_state WHERE agent_id = $1`, agentId)
	return err
}

// LoadDispatchedStates returns every agent's last dispatched state, to seed the
// in-memory partial-converge baseline on startup.
//
// Rows written before the JSON tags were renamed still carry the old keys,
// and this baseline is what the partial diff compares a fresh state
// against.
func LoadDispatchedStates(db *sql.DB) (map[string]types.DesiredState, error) {
	rows, err := db.Query(`SELECT agent_id, state FROM dispatched_state`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	states := map[string]types.DesiredState{}
	for rows.Next() {
		var agentId string
		var resources []byte
		if err := rows.Scan(&agentId, &resources); err != nil {
			return nil, err
		}
		var state types.DesiredState
		if err := types.UnmarshalStoredState(resources, &state); err != nil {
			return nil, err
		}
		states[agentId] = state
	}
	return states, rows.Err()
}
