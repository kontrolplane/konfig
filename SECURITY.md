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

- **the agent executes converge actions with the privileges it runs as.** treat the enrolment token as an access boundary, not a sandbox.
- **credentials cross the network.** terminate tls in front of the controlplane's http api and secure the nats connection (token + tls) in production.
- **file-store content is verified by sha256** on the agent, so a tampered transfer is detected: but integrity is not confidentiality; use a secured transport.

the controlplane's environment variables, and what each one exposes if it is left unset, are described in `pkg/variables`.

## supported versions

konfig is pre-1.0 and under active development. security fixes are applied to `main`; there is no long-term-support branch yet.
