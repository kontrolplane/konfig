-- Per-organisation sealing keypair. The public key seals secrets committed to
-- the config repo as ENC[...] values; the private key, encrypted at rest with
-- the controlplane master key, opens them at render time.
CREATE TABLE IF NOT EXISTS org_keys (
    organisation_id       UUID PRIMARY KEY REFERENCES organisations(id),
    public_key            BYTEA NOT NULL,
    encrypted_private_key BYTEA NOT NULL,
    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
