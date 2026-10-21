# security policy

## reporting a vulnerability

do not report security vulnerabilities in public github issues.

report them privately through github's [private vulnerability reporting](https://github.com/kontrolplane/konfig/security/advisories/new) ("report a vulnerability" on the repository's security tab). we aim to acknowledge a report within a few business days, and we will keep you updated while we work on a fix.

include:

- what the vulnerability is and what an attacker gains from it.
- steps to reproduce, or a proof of concept.
- the affected version, tag or commit.
- a suggested fix, if you have one.

give us reasonable time to investigate and ship a fix before you disclose it publicly.

## supported versions

konfig is pre-1.0. **only the most recent release is supported.** fixes land on `main` and ship in the next tag. there are no maintenance branches and no backports to earlier tags.

`install.sh` installs the latest non-prerelease tag unless `KONFIG_VERSION` pins another, so a fresh install gets the supported version. if you have pinned an older tag, upgrading is how you remediate an advisory.

pre-1.0 also means any release can contain a breaking change. when a security fix needs one, the release notes say so.

## before you deploy

konfig changes managed hosts as root. these are the properties that decide who can do what to your fleet.

### who has root on your hosts

the agent runs as root on purpose, because it manages users, mounts, sysctls and units. the systemd unit sets no `User=` and the agent image has no `USER` line. everything the agent runs, operator-authored `command` resources included, runs as root. that makes these root-equivalent on every host they can reach:

- write access to the organisation's config repository.
- the `owner` and `admin` roles. they can run a shell command on any host in the organisation (`konfig run`, `POST /agents/{id}/tasks`), push a document to a single host (`POST /agents/{id}/apply`), upload file-store content and change the git source. a `member` can do none of these.

the agent removes its own credentials (`AGENT_TOKEN`, `NATS_URL`, `KONFIG_MASTER_KEY`, `JWT_SIGNING_TOKEN`) from the environment it hands to child processes. that stops a careless `command` resource from printing them. it is not containment: the child is root and can read `/etc/konfig/agent.env` and `/etc/konfig/agent.credential` off disk.

### what a leaked `agent.env` gives away

`/etc/konfig/agent.env` holds the organisation's enrolment token (`AGENT_TOKEN`) and the agent bus password (inside `NATS_URL`). every host in the organisation has the same token and every host on the broker has the same password. the token stays in the file after enrolment so the agent can re-enrol. whoever holds the file can:

- **enrol an agent of their own.** enrolment is accepted automatically unless the controlplane runs with `AGENT_ACCEPTANCE=manual`, which holds new agents until someone approves them (`konfig enrolments pending`). an agent reports its own facts, so it can claim facts that match any profile and receive that profile's rendered config, secrets opened.
- **read other hosts' traffic.** with the broker config konfig ships (`packaging/nats/nats.conf`), every agent shares one bus user, and that user may subscribe to `agent.>` and `_INBOX.>`. so any holder can read the desired state of every other agent on the broker, in every organisation, along with their artifact replies (rendered config, opened secrets) and enrolment replies (credentials). the broker does stop an agent from publishing desired state to another host, publishing events, or forging a reply. per-host subscriptions need a bus credential per host, which konfig does not have yet.

treat `agent.env` as a key to every secret the broker carries to any agent.

### transport

secrets and credentials cross the network, so secure both connections in production.

- **the http api.** the controlplane serves plain http. terminate tls in front of it and set `FRONTEND_URL` to the `https://` address, because the session cookie is marked `Secure` only when it is. the cookie is not `HttpOnly`, since the console reads it, so any script running on the console's origin can read the session token.
- **the message bus.** the controlplane opens sealed (`ENC[...]`) values before it dispatches, so desired state on the bus carries secrets in plaintext. the bus password itself travels in `NATS_URL`. the shipped broker config sets passwords but no tls. add tls to the broker and use a `tls://` address in `NATS_URL`. konfig sets no tls options of its own, so the broker's certificate has to chain to the system trust store on the controlplane and on every host, and client certificates are not supported.

### file-store hashes

file-store content fetched by reference is checked against a sha256 on the agent. that catches a corrupted download or a poisoned cache entry. it is not an authenticity control: the expected hash travels in the same desired-state message as the content it checks, so anything that can alter bus traffic can alter both. it also covers only one of three delivery paths. a rendered template, and everything sent over the agentless ssh path, is inlined by the controlplane with no hash at all. the hash does not replace a secure transport.

### secrets and backups

`KONFIG_MASTER_KEY` wraps every organisation's sealing key. it has no rotation path, and losing it makes every sealed value in every organisation permanently unreadable. `docs/operations.md` covers what to back up, what cannot be recovered and what rotating each of the other secrets costs. `pkg/variables/variables.go` documents the authentication settings.

## verifying a release

every release binary, deb, rpm and container image is published with a sigstore build-provenance attestation, signed by github's oidc identity for this repository's release workflow.

this matters because the check `install.sh` performs is weaker than it looks. `SHA256SUMS` comes from the same release, over the same channel, as the binary. it detects a truncated or corrupted download and nothing else: anyone who could publish a malicious binary could publish a matching sum. the attestation is what ties an artifact to the workflow run and the commit that produced it.

verifying needs `gh` 2.49 or later:

```sh
# a binary or a package, after downloading it from the release page
gh attestation verify konfig-agent-linux-amd64 \
  --repo kontrolplane/konfig \
  --signer-workflow kontrolplane/konfig/.github/workflows/continuous-integration.yml

# a container image, by tag or by digest (image tags drop the leading v)
gh attestation verify oci://ghcr.io/kontrolplane/konfig/agent:0.3.0 \
  --repo kontrolplane/konfig \
  --signer-workflow kontrolplane/konfig/.github/workflows/continuous-integration.yml
```

`--signer-workflow` is the flag that does the work. `--repo` on its own accepts an attestation from *any* workflow in the repository, so a workflow an attacker had added would still verify. naming the workflow path means only the release pipeline counts.

the output names the commit the artifact was built from.

to verify on an air-gapped host, run these on a connected machine and copy the output across:

- `gh attestation download <artifact> --repo kontrolplane/konfig`, which writes the bundle to `<digest>.jsonl`.
- `gh attestation trusted-root > trusted_root.jsonl`.

then pass `--bundle <digest>.jsonl --custom-trusted-root trusted_root.jsonl` to `gh attestation verify` on the isolated host.
