# konfig config check

a github action for the repository your konfig config lives in. it formats,
validates and - when you give it a controlplane - plans your pull request
against the fleet, so a reviewer reads what a change would actually do before
it merges.

it runs in two tiers, and the order is the point:

1. **local checks.** `konfig fmt -check` and `konfig validate` need no
   controlplane, no network and no credentials. a fork's pull request gets
   these, and a mistyped reference fails in seconds against nothing rather than
   after a round trip.
2. **the plan.** with an `endpoint` and `token`, `konfig plan --ref` asks the
   controlplane what this commit would change. it clones the ref, renders every
   host's would-be state through the same code a converge uses, and diffs it
   against the state each host was last sent. nothing is dispatched and no agent
   is contacted.

the plan reports **resource names and never their contents**, so it is safe to
paste into a pull request even when the change touches a sealed value:
`file.app_config changed`, not the secret.

## quickstart

drop this in `.github/workflows/konfig.yml` in your **config repository**:

```yaml
name: konfig

on:
  pull_request:

permissions:
  contents: read

jobs:
  config-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0
```

that is the whole local tier: formatting and validation, no secrets, works on
pull requests from forks. everything below adds to it.

`v0.1.0` stands in for a real tag: use the
[latest release](https://github.com/kontrolplane/konfig/releases/latest), and
keep the action ref and the `version` input on the same one so the action and
the binary it runs cannot drift apart.

## with a controlplane

to plan the pull request against your fleet and have the result commented on it:

```yaml
name: konfig

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write   # required for the comment; without it the report
                         # still lands on the job summary

jobs:
  config-check:
    runs-on: ubuntu-latest
    # a fork's head commit is not in your repository, so the controlplane has
    # nothing to clone - and a fork's pull request must not reach your secrets
    # anyway. it still gets the local checks from the job above.
    if: github.event.pull_request.head.repo.full_name == github.repository
    steps:
      - uses: actions/checkout@v4
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0
          endpoint: ${{ vars.KONFIG_ENDPOINT }}
          token: ${{ secrets.KONFIG_TOKEN }}
```

## as a merge gate

by default a plan that finds changes is **reported, not fatal** - a pull request
that changes configuration is the normal case, and a check that fails on every
one of them gets switched off within a week. turn the gate on for a repository
where a change is meant to be approved rather than merged:

```yaml
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0
          endpoint: ${{ vars.KONFIG_ENDPOINT }}
          token: ${{ secrets.KONFIG_TOKEN }}
          fail-on-changes: 'true'
```

now the check is red until somebody reads the plan, and green with "no config
drift" when the branch would change nothing. pair it with a required status
check on the branch.

## reading the result in your own job

```yaml
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        id: konfig
        with:
          version: v0.1.0
          endpoint: ${{ vars.KONFIG_ENDPOINT }}
          token: ${{ secrets.KONFIG_TOKEN }}

      - if: steps.konfig.outputs.changed == 'true'
        run: echo "this pull request changes the fleet"
```

`changed` is `"true"`, `"false"`, or **empty**. empty means the plan did not run
or could not run - a controlplane that was unreachable, a ref it could not check
out, an organisation with no git source. treat empty as "we do not know", never
as "nothing would change"; the action itself already fails the job in that case.

## inputs

| input | default | what it does |
| --- | --- | --- |
| `directory` | `.` | the config repository directory, for a repo where `konfig.hcl` is not at the root. |
| `version` | `latest` | the konfig release to install: a tag such as `v0.1.0`, `latest`, or `installed` to use a konfig already on PATH. **pin it** - see below. |
| `endpoint` | `''` | controlplane endpoint. omit and only the local checks run. |
| `token` | `''` | controlplane token. pass from a secret. |
| `profile` | `''` | profile to dry-run with `konfig test`. omit and no dry run happens. |
| `plan` | `'true'` | plan the head commit when an endpoint is given. |
| `fail-on-changes` | `'false'` | fail the job when the plan says the ref would change something. |
| `comment` | `'true'` | comment the report on the pull request. needs `pull-requests: write`. |

## outputs

| output | what it is |
| --- | --- |
| `changed` | `"true"`, `"false"`, or empty when the plan did not or could not run. |
| `plan` | path to the plan's raw output, for a caller that wants to render it itself. |

## pin the version

`version: latest` is the default because it is the one that works before you
have picked a release, but a config gate whose behaviour changes under your team
the morning konfig cuts a release is a gate they stop trusting. pin the action
ref and the `version` input to the same tag, bump both deliberately, and let
dependabot open the pull request:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

the action verifies the binary it downloads against the `SHA256SUMS` published
with the release, and fails if it does not match.

## the token

`token` is a konfig session token - the one `konfig login` saves. store it as a
repository secret and pass it as `${{ secrets.KONFIG_TOKEN }}`; the action puts
it in the step environment, never on a command line, and masks it in the log.

two things to know before you wire it up:

- **it expires.** the controlplane's `JWT_TOKEN_EXPIRY` is 72 hours by default,
  so a secret holding one needs rotating on that cadence. konfig has no
  long-lived machine credential yet. mint the token in a preceding step if you
  have a way to, or raise `JWT_TOKEN_EXPIRY` on the controlplane that serves CI.
- **do not expose it to forks.** `pull_request` does not give a fork's workflow
  your secrets, which is the correct default. keep it that way - gate the
  controlplane tier on `github.event.pull_request.head.repo.full_name ==
  github.repository` as above, and never move this to `pull_request_target`.

## where the output goes

the report is written to the **job summary** on every run that plans or dry-runs,
so it is on the check's own page rather than buried in the log. when `comment` is
on and the event is a `pull_request`, the same markdown is posted on the pull
request - edited in place on each push, so a branch carries one comment that is
current rather than a column of stale ones.

if the job has no `pull-requests: write`, the comment is skipped with a warning
and the job is **not** failed: a missing permission should not read as "your
config is broken".

## what makes the job fail

| condition | fails |
| --- | --- |
| a file needs formatting | yes |
| `konfig validate` finds a problem | yes |
| the plan could not run at all | yes |
| the dry run failed on an agent | yes |
| the plan says the ref would change something | only with `fail-on-changes: 'true'` |
| the comment could not be posted | no, a warning |

## requirements

- a linux or macos runner, amd64 or arm64.
- `curl`. `gh` (preinstalled on github-hosted runners) for the comment.
- `actions/checkout` before this action, so there is a repository to check.
