# security policy

## reporting a vulnerability

please **do not** report security vulnerabilities through public github issues.

instead, report them privately through github's [security advisory](https://github.com/kontrolplane/konfig/security/advisories/new) flow ("report a vulnerability"). we aim to acknowledge a report within a few business days and will keep you informed as we work on a fix.

when reporting, please include:

- a description of the vulnerability and its impact.
- steps to reproduce, or a proof of concept.
- affected version(s) or commit.
- any suggested remediation, if you have one.

please give us reasonable time to investigate and release a fix before any public disclosure.

## scope and hardening notes

konfig is configuration-management software that executes changes on managed hosts. a few properties are important to understand when deploying it:

- **the agent runs as root and executes operator-authored commands as root.** this is deliberate - it manages users, mounts, sysctls and units - and it means anyone who can author configuration for a host has root on that host. treat write access to the config repository, and the enrolment token, as equivalent to root on every host in the organisation. the agent does scrub its own credentials (`AGENT_TOKEN`, `NATS_URL`, `KONFIG_MASTER_KEY`, `JWT_SIGNING_TOKEN`) from the environment it hands to child processes, which stops a careless `command` resource from printing them - that is hygiene, not containment, and a root child can read the agent's credential off disk regardless.
- **credentials cross the network.** terminate tls in front of the controlplane's http api and secure the nats connection (password + tls) in production.
- **file-store content fetched by reference is checked against a sha256** on the agent, which catches a corrupted download or a poisoned cache entry. it is not an authenticity control: the expected hash travels in the same desired-state message as the content it checks, so anything that can alter bus traffic can alter both. and it covers one of three delivery paths - a rendered template and everything sent over the agentless ssh path are inlined by the controlplane with no hash at all. secure the transport; the hash is not a substitute for it.

the controlplane's environment variables, and what each one exposes if it is left unset, are described in `pkg/variables`. `docs/operations.md` covers what to back up and what cannot be recovered - `KONFIG_MASTER_KEY` above all, which has no rotation path and whose loss makes every sealed value in every organisation permanently unreadable.

## supported versions

konfig is pre-1.0 and under active development. **only the most recent release is supported.** fixes land on `main` and ship in the next tag; there are no maintenance branches and no backports to earlier tags. `install.sh` follows the latest non-prerelease tag by default, so the supported version is what a fresh install gets - if you are pinned to an older tag with `KONFIG_VERSION`, upgrading is the remediation path for any advisory.

pre-1.0 also means a breaking change can appear in any release. we will say so in the release notes when a security fix requires one.

## verifying a release

every release binary, deb, rpm and container image is published with a sigstore build-provenance attestation, signed by github's oidc identity for this repository's release workflow.

this matters because the check `install.sh` performs is weaker than it looks: `SHA256SUMS` is fetched from the same release over the same channel as the binary, so it detects a truncated or corrupted download and nothing else - anyone who could publish a malicious binary could publish a matching sum. the attestation is what ties an artifact to the workflow run and the commit that produced it.

verifying needs `gh` 2.49 or later:

```sh
# a binary or a package, after downloading it from the release page
gh attestation verify konfig-agent-linux-amd64 \
  --repo kontrolplane/konfig \
  --signer-workflow kontrolplane/konfig/.github/workflows/continuous-integration.yml

# a container image, by tag or by digest
gh attestation verify oci://ghcr.io/kontrolplane/konfig/agent:0.3.0 \
  --repo kontrolplane/konfig \
  --signer-workflow kontrolplane/konfig/.github/workflows/continuous-integration.yml
```

`--signer-workflow` is the part that does the work. `--repo` on its own accepts an attestation from *any* workflow in the repository, so a workflow an attacker had added would still verify; naming the workflow path means only the release pipeline counts.

the output names the commit the artifact was built from. on an air-gapped host, run `gh attestation trusted-root > trusted_root.jsonl` on a connected machine and pass `--bundle` and `--custom-trusted-root` on the isolated one.
