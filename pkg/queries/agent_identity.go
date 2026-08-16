package queries

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// HashCredential is how an agent credential is stored and compared: sha256, hex.
// The controlplane never needs to read a credential back, only to check one, so
// keeping the plaintext would be a liability with no use.
func HashCredential(credential string) string {
	sum := sha256.Sum256([]byte(credential))
	return hex.EncodeToString(sum[:])
}

// CredentialMatches compares a presented credential against a stored hash in
// constant time. Not because a timing attack on a 32-byte random token is
// practical, but because `==` on a secret is the kind of thing that is correct
// until the secret changes shape.
func CredentialMatches(presented, storedHash string) bool {
	if storedHash == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(HashCredential(presented)), []byte(storedHash)) == 1
}

const getAgentIdentityQuery = `
SELECT agent_id, organisation_id, public_key, credential_hash, status, created_at, accepted_at
FROM agent_identities WHERE agent_id = $1;`

// AgentIdentityRecord is an identity plus the stored credential hash, which the
// exported type deliberately does not carry.
type AgentIdentityRecord struct {
	types.AgentIdentity
	CredentialHash string
}

// GetAgentIdentity returns the recorded identity for an agent id, or
// sql.ErrNoRows when the agent has never enrolled.
func GetAgentIdentity(db *sql.DB, agentId string) (AgentIdentityRecord, error) {

	var record AgentIdentityRecord
	var acceptedAt sql.NullTime

	err := db.QueryRow(getAgentIdentityQuery, agentId).Scan(
		&record.AgentId,
		&record.OrganisationId,
		&record.PublicKey,
		&record.CredentialHash,
		&record.Status,
		&record.CreatedAt,
		&acceptedAt,
	)
	if err != nil {
		return AgentIdentityRecord{}, err
	}
	if acceptedAt.Valid {
		record.AcceptedAt = &acceptedAt.Time
	}
	return record, nil
}

const insertAgentIdentityQuery = `
INSERT INTO agent_identities (agent_id, organisation_id, public_key, credential_hash, status, accepted_at)
VALUES ($1, $2, $3, $4, $5, $6);`

// EnrolAgentParams records one agent's identity at enrolment.
type EnrolAgentParams struct {
	AgentId        string
	OrganisationId uuid.UUID
	PublicKey      string
	CredentialHash string
	Status         string
}

// EnrolAgent records a new identity. It fails when the agent id is already
// enrolled, which is the point: re-enrolment is a decision an operator makes by
// revoking the old identity, not something a host can do by asking twice.
func EnrolAgent(db *sql.DB, args EnrolAgentParams) error {

	var acceptedAt interface{}
	if args.Status == types.EnrolmentAccepted {
		acceptedAt = time.Now()
	}

	_, err := db.Exec(insertAgentIdentityQuery,
		args.AgentId, args.OrganisationId, args.PublicKey, args.CredentialHash, args.Status, acceptedAt)
	if err != nil {
		return fmt.Errorf("recording agent identity: %w", err)
	}
	return nil
}

const acceptAgentQuery = `
UPDATE agent_identities
SET status = $3, credential_hash = $4, accepted_at = CURRENT_TIMESTAMP
WHERE agent_id = $1 AND organisation_id = $2 AND status = $5;`

// AcceptAgent approves a pending enrolment and stores the credential it is
// issued. Scoped to the organisation, and conditional on the row still being
// pending so two approvals cannot issue two credentials for one agent.
func AcceptAgent(db *sql.DB, agentId string, organisationId uuid.UUID, credentialHash string) error {

	result, err := db.Exec(acceptAgentQuery, agentId, organisationId,
		types.EnrolmentAccepted, credentialHash, types.EnrolmentPending)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return errors.New("no pending agent with that id in this organisation")
	}
	return nil
}

const setCredentialQuery = `
UPDATE agent_identities
SET status = $3, credential_hash = $4, accepted_at = CURRENT_TIMESTAMP
WHERE agent_id = $1 AND organisation_id = $2;`

// AcceptAgentIdentity issues (or re-issues) a credential for an agent that is
// already recorded, whatever its current status. Used when a host re-enrols with
// the key it first presented: same key means the same host, so it recovers a
// lost credential without an operator, and without the organisation token
// becoming a way in for anybody else.
func AcceptAgentIdentity(db *sql.DB, agentId string, organisationId uuid.UUID, credentialHash string) error {

	result, err := db.Exec(setCredentialQuery, agentId, organisationId, types.EnrolmentAccepted, credentialHash)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return errors.New("no enrolled agent with that id in this organisation")
	}
	return nil
}

const listAgentIdentitiesQuery = `
SELECT agent_id, organisation_id, public_key, status, created_at, accepted_at
FROM agent_identities
WHERE organisation_id = $1 AND ($2 = '' OR status = $2)
ORDER BY created_at DESC;`

// ListAgentIdentities lists an organisation's enrolled agents, optionally
// filtered by status ("" for all). Never returns the credential hash.
func ListAgentIdentities(db *sql.DB, organisationId uuid.UUID, status string) ([]types.AgentIdentity, error) {

	rows, err := db.Query(listAgentIdentitiesQuery, organisationId, status)
	if err != nil {
		return nil, fmt.Errorf("listing agent identities: %w", err)
	}
	defer rows.Close()

	identities := []types.AgentIdentity{}
	for rows.Next() {
		var identity types.AgentIdentity
		var acceptedAt sql.NullTime
		if err := rows.Scan(&identity.AgentId, &identity.OrganisationId, &identity.PublicKey,
			&identity.Status, &identity.CreatedAt, &acceptedAt); err != nil {
			return nil, err
		}
		if acceptedAt.Valid {
			identity.AcceptedAt = &acceptedAt.Time
		}
		identities = append(identities, identity)
	}
	return identities, rows.Err()
}

const revokeAgentIdentityQuery = `
DELETE FROM agent_identities WHERE agent_id = $1 AND organisation_id = $2;`

// RevokeAgentIdentity forgets an agent's identity, so the host must enrol again
// with the organisation's token. This is how a compromised agent is removed
// without rotating the credential every other agent holds.
func RevokeAgentIdentity(db *sql.DB, agentId string, organisationId uuid.UUID) error {

	result, err := db.Exec(revokeAgentIdentityQuery, agentId, organisationId)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return errors.New("no enrolled agent with that id in this organisation")
	}
	return nil
}
