# secrets

A `value` block normally holds plaintext, so it is safe to commit only because it carries nothing sensitive. A **sealed secret** lets a value carry a password or token in the same repository: the secret is encrypted to the organisation before it is committed, and only the controlplane can open it, only while rendering an agent's state.

Secrets follow the same rule as the rest of konfig: committed to the config repo, reviewed in a pull request, reconciled on sync. Nothing is pushed by hand.

## enabling secrets

Set a master key on the controlplane. It encrypts each organisation's sealing private key at rest, so the database alone never yields a usable key.

```sh
KONFIG_MASTER_KEY=$(head -c 32 /dev/urandom | base64)   # 32 bytes, base64
```

Pass it to the controlplane (`KONFIG_MASTER_KEY`). Leaving it unset disables secrets: `ENC[...]` values are dispatched unchanged and never open, and `konfig seal` reports that the feature is off. Keep the key out of the config repo and back it up; losing it means resealing every secret.

## sealing a value

Each organisation has a keypair, generated the first time it is needed. `konfig seal` fetches the public key and encrypts a secret to it, printing an `ENC[...]` string:

```sh
konfig seal --value 'super-secret-password'
# ENC[7Y+24x3UpzaHVz79Zqj2JDLcQ9fCCYNg1qtE+/LNmUR...]

printf '%s' "$password" | konfig seal            # or read from stdin
```

The `ENC[...]` string is safe to commit. Paste it into a `value` block in `konfig.hcl` like any other value:

```hcl
value "acme-web-secrets" {
  priority = 20
  data = {
    db_password = "ENC[7Y+24x3UpzaHVz79Zqj2JDLcQ9fCCYNg1qtE+/LNmUR...]"
  }
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "application"
  }
}
```

Reference it from a document exactly as you would a plaintext value:

```hcl
file "acme-web-secrets" {
  path    = "/etc/acme-web/secrets.env"
  mode    = "0640"
  content = "DB_PASSWORD=${value.db_password}\n"
}
```

## how it works

The keypair is a NaCl anonymous box (curve25519): the public key seals, the private key opens. Anyone with the public key can seal a new secret, which is why sealing needs no special rights; only the controlplane holds the private key. The private key is stored encrypted with the master key (secretbox), so a database dump is not enough to open anything.

- **Render-time decryption only.** The controlplane opens `ENC[...]` values only while building an agent's dispatched state. The state API and web client render the sealed marker, so plaintext never leaves in a returned document. `GET /agents/{id}/state` shows `ENC[...]`, not the secret.
- **Fails closed.** A value that cannot be opened (wrong key, corrupt ciphertext, secrets disabled) is left as ciphertext and logged, never replaced with a wrong or empty secret, so a misconfiguration is visible rather than silent.
- **Redaction.** The plaintext dispatched to an agent is tracked and scrubbed from that agent's task reports before they are stored or emitted as events, so a secret an agent echoes back (a failed command, a diff) does not leak into the database or the event stream.

## external references

If you already run a secret manager, a value can point at a secret the controlplane resolves at render time instead of carrying a sealed copy. Two schemes are built in:

```hcl
value "acme-web-secrets" {
  data = {
    db_password = "env://ACME_DB_PASSWORD"        # from the controlplane's environment
    api_token   = "file:///run/secrets/api_token" # from a file on the controlplane
  }
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "application"
  }
}
```

These resolve on the same path as sealed values: only at dispatch, never in a returned document, redacted from task reports, and left as the literal marker (logged) if the variable is unset or the file is missing, so a misconfiguration fails closed rather than shipping an empty secret. Use them to bridge to systemd credentials, a mounted secret, or a Vault agent that writes to a file. They need no `KONFIG_MASTER_KEY`, but the secret is only as protected as the controlplane's environment and filesystem, so sealed values remain the default for secrets that live in the repo.

## limits

- An operator with `run` rights can still read a rendered file on a host via `file_read`. The auth token is a fence around who can operate the fleet, not a sandbox around what an operator can read once a secret is on disk.
- Rotating the master key requires resealing existing secrets: seal them again against the same organisation and commit the new `ENC[...]` strings.
- External references cover `env://` and `file://` (see above). Dedicated backends (Vault, AWS SSM) are not wired up; use a sidecar that populates an environment variable or a file, or seal the secret into the repo.
