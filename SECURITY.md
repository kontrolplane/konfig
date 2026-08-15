# security policy

## reporting a vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately through GitHub's [security advisory](https://github.com/kontrolplane/konfig/security/advisories/new) flow ("Report a vulnerability"). We aim to acknowledge a report within a few business days and will keep you informed as we work on a fix.

When reporting, please include:

- A description of the vulnerability and its impact.
- Steps to reproduce, or a proof of concept.
- Affected version(s) or commit.
- Any suggested remediation, if you have one.

Please give us reasonable time to investigate and release a fix before any public disclosure.

## scope and hardening notes

konfig is configuration-management software that executes changes on managed hosts. A few properties are important to understand when deploying it:

- **The agent executes converge actions with the privileges it runs as.** Treat the enrolment token as an access boundary, not a sandbox.
- **Credentials cross the network.** Terminate TLS in front of the controlplane's HTTP API and secure the NATS connection (token + TLS) in production.
- **File-store content is verified by sha256** on the agent, so a tampered transfer is detected: but integrity is not confidentiality; use a secured transport.

The controlplane's environment variables, and what each one exposes if it is left unset, are described in `pkg/variables`.

## supported versions

konfig is pre-1.0 and under active development. Security fixes are applied to `main`; there is no long-term-support branch yet.
