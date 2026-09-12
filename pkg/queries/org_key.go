package queries

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/secrets"
)

// EnsureOrgKeypair generates and stores an organisation's sealing keypair if it
// has none, encrypting the private key at rest with the master key. It is a
// no-op when the key already exists, so it is safe to call before any sealing
// or opening. Returns the organisation's public key.
//
// ON CONFLICT DO NOTHING handles a race where two requests create the key
// at once; the loser reads the winner's key below.
func EnsureOrgKeypair(ctx context.Context, db *sql.DB, organisationId uuid.UUID, masterKey []byte) ([]byte, error) {

	if len(masterKey) == 0 {
		return nil, fmt.Errorf("secrets are not enabled (set KONFIG_MASTER_KEY)")
	}

	if public, err := orgPublicKey(ctx, db, organisationId); err == nil {
		return public, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	public, private, err := secrets.GenerateKeypair()
	if err != nil {
		return nil, err
	}
	encrypted, err := secrets.EncryptPrivateKey(masterKey, private)
	if err != nil {
		return nil, err
	}

	_, err = db.ExecContext(ctx,
		`INSERT INTO org_keys (organisation_id, public_key, encrypted_private_key) VALUES ($1, $2, $3) ON CONFLICT (organisation_id) DO NOTHING;`,
		organisationId, public, encrypted,
	)
	if err != nil {
		return nil, fmt.Errorf("storing org keypair: %w", err)
	}

	return orgPublicKey(ctx, db, organisationId)
}

// OrgPrivateKey returns an organisation's decrypted private key for opening
// sealed values at render time.
func OrgPrivateKey(ctx context.Context, db *sql.DB, organisationId uuid.UUID, masterKey []byte) (publicKey, privateKey []byte, err error) {

	if len(masterKey) == 0 {
		return nil, nil, fmt.Errorf("secrets are not enabled (set KONFIG_MASTER_KEY)")
	}

	var encrypted []byte
	err = db.QueryRowContext(ctx, `SELECT public_key, encrypted_private_key FROM org_keys WHERE organisation_id = $1`, organisationId).Scan(&publicKey, &encrypted)
	if err != nil {
		return nil, nil, err
	}

	private, err := secrets.DecryptPrivateKey(masterKey, encrypted)
	if err != nil {
		return nil, nil, err
	}
	return publicKey, private, nil
}

func orgPublicKey(ctx context.Context, db *sql.DB, organisationId uuid.UUID) ([]byte, error) {
	var public []byte
	err := db.QueryRowContext(ctx, `SELECT public_key FROM org_keys WHERE organisation_id = $1`, organisationId).Scan(&public)
	return public, err
}
