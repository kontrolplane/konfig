# konfig config check

a github action for the repository your konfig config lives in. it checks
formatting, validates, and - when you give it a controlplane - plans your pull
request against the fleet, so a reviewer sees what a change would do before it
merges.

it runs in two tiers, local first:

1. **local checks.** `konfig fmt -check` and `konfig validate` need no
   controlplane, no network and no credentials. a fork's pull request gets
   these, and a mistyped reference fails in seconds instead of after a round
   trip to a controlplane.
2. **the plan.** with an `endpoint` and `token`, `konfig plan --ref` asks the
   controlplane what the pull request's head commit would change. the
   controlplane clones that commit from the organisation's git source, renders
   every host's would-be state through the same code a converge uses, and diffs
   it against the state each host was last sent. nothing is dispatched and no
   agent is contacted.

the plan reports **resource names, never their contents**, so it is safe to
paste into a pull request even when the change touches a sealed value: the line
reads `~ file.app_config`, not the secret. the optional dry run (`profile`,
below) is not like this; see [inputs](#inputs).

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

that is the local tier: formatting and validation, no secrets, and it works on
pull requests from forks. the sections below add to it.

`v0.1.0` stands in for a real tag. use the
[latest release](https://github.com/kontrolplane/konfig/releases/latest), and
keep the action ref and the `version` input on the same tag so the action and
the binary it runs cannot drift apart.

## with a controlplane

to plan the pull request against your fleet and comment the result on it, add a
second job next to the one above:

```yaml
name: konfig

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write   # for the comment; without it the report still
                         # lands on the job summary

jobs:
  config-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0

  plan:
    runs-on: ubuntu-latest
    # skip forks: a fork's head commit is not in your repository, so the
    # controlplane has nothing to clone, and a fork's pull request must not
    # reach your secrets anyway. forks still get the config-check job above.
    if: github.event.pull_request.head.repo.full_name == github.repository
    steps:
      - uses: actions/checkout@v4
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0
          endpoint: ${{ vars.KONFIG_ENDPOINT }}
          token: ${{ secrets.KONFIG_TOKEN }}
```

the `plan` job runs the local checks again before it plans, which costs a few
seconds. if your repository never takes pull requests from forks, the `plan` job
alone is enough.

the controlplane clones from the organisation's git source, not from the
runner's checkout, so this has to be the repository that git source points at.

## as a merge gate

by default a plan that finds changes is **reported, not fatal**. a pull request
that changes configuration is the normal case, and a check that fails on every
one of them gets switched off within a week. turn the gate on for a repository
where every change should be approved before it merges:

```yaml
      - uses: kontrolplane/konfig/.github/actions/config-check@v0.1.0
        with:
          version: v0.1.0
          endpoint: ${{ vars.KONFIG_ENDPOINT }}
          token: ${{ secrets.KONFIG_TOKEN }}
          fail-on-changes: 'true'
```

the check is then red whenever the plan finds a change, and green with "no
config drift" when the commit would change nothing. pair it with a required
status check on the branch.

an agent that has never converged has no baseline to diff against. the plan
lists it with a note, but it does not count as a change, so it neither sets
`changed` nor trips the gate.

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

`changed` is `"true"`, `"false"`, or **empty**. empty means the plan was skipped
(no `endpoint`, or `plan: 'false'`) or could not run: an unreachable
controlplane, a rejected token, a ref it could not check out, an organisation
with no git source. treat empty as "we do not know", never as "nothing would
change". when the plan could not run, the action fails the job itself.

## inputs

| input | default | what it does |
| --- | --- | --- |
| `directory` | `.` | the config directory, for a repository where `konfig.hcl` is not at the root. used by `fmt` and `validate` only; the plan reads the organisation's git source. |
| `version` | `latest` | the konfig release to install: a tag such as `v0.1.0`, `latest`, or `installed` to use a konfig already on PATH. **pin it**, see below. |
| `endpoint` | `''` | controlplane endpoint. omit it and only the local checks run. |
| `token` | `''` | controlplane token. pass it from a secret. |
| `profile` | `''` | a profile to dry-run with `konfig test --profile` on every agent it matches. needs `endpoint`. omit it and no dry run happens. see the note below. |
| `plan` | `'true'` | plan the pull request's head commit when `endpoint` is set. |
| `fail-on-changes` | `'false'` | fail the job when the plan says the commit would change something. |
| `comment` | `'true'` | comment the report on the pull request. needs `pull-requests: write`. |

the dry run is not a plan of the pull request. `konfig test` dry-runs the config
the controlplane already has, so it shows what a converge would do now, not what
this commit would do. it also reports a unified diff of each file it would
change, rendered with sealed values already unsealed, and that diff goes into
the job summary and the pull request comment. leave `profile` unset for a
profile whose files carry sealed values.

## outputs

| output | what it is |
| --- | --- |
| `changed` | `"true"`, `"false"`, or empty when the plan was skipped or could not run. |
| `plan` | path to the plan's raw output (stdout and stderr), for a caller that wants to render it itself. set whenever the plan step ran. |

## pin the version

`version: latest` is the default because it works before you have picked a
release, and the action logs a warning each time it uses it. but a gate whose
behaviour changes under your team the morning konfig cuts a release is a gate
they stop trusting. pin the action ref and the `version` input to the same tag
and bump both deliberately.

dependabot can open the pull request for the action ref:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

it bumps the `uses:` ref only, not the `version` input, so edit `version` to
match in the same pull request before merging it.

the action checks the binary it downloads against the `SHA256SUMS` published
with the release and fails on a mismatch. a release without `SHA256SUMS` is
installed unverified, with a warning.

## the token

`token` is a konfig session token, the one `konfig login` saves. store it as a
repository secret and pass it as `${{ secrets.KONFIG_TOKEN }}`. the action puts
it in the step environment, never on a command line, and masks it in the log.

two things to know before you wire it up:

- **it expires.** the controlplane's `JWT_TOKEN_EXPIRY` is 72 hours by default,
  so a secret holding one needs rotating on that cadence. konfig has no
  long-lived machine credential yet. mint the token in an earlier step if you
  have a way to, or raise `JWT_TOKEN_EXPIRY` on the controlplane that serves CI.
- **do not expose it to forks.** `pull_request` does not give a fork's workflow
  your secrets, which is the right default. keep it that way: gate the
  controlplane tier on `github.event.pull_request.head.repo.full_name ==
  github.repository` as above, and never move this to `pull_request_target`.

## where the output goes

the report goes to the **job summary** on every run that plans or dry-runs, so
it is on the check's own page instead of buried in the log. each section is cut
at 30,000 bytes, with a note pointing at the job log for the rest.

when `comment` is on and the event is `pull_request`, the same markdown is
posted on the pull request. later pushes edit that comment in place, so a branch
carries one current comment instead of a column of stale ones. the edit targets
the last comment the workflow token posted, so another workflow that also
comments as `github-actions` on the same pull request will overwrite it, and the
other way round.

if the job has no `pull-requests: write`, the comment is skipped with a warning
and the job is **not** failed: a missing permission should not read as "your
config is broken".

## what makes the job fail

| condition | fails |
| --- | --- |
| konfig cannot be installed, or fails its checksum | yes |
| a file needs formatting or does not parse | yes |
| `konfig validate` finds a problem | yes |
| the plan could not run | yes |
| the dry run failed on an agent | yes |
| the plan says the commit would change something | only with `fail-on-changes: 'true'` |
| the comment could not be posted | no, a warning |

the install, `fmt` and `validate` steps stop the job where they fail, so a
formatting problem means validation, the plan and the dry run do not run. the
plan and the dry run always write the report before their failure fails the job.

## requirements

- a linux or macos runner, amd64 or arm64.
- `curl` and `sha256sum` or `shasum` for the install, and `gh` (preinstalled on
  github-hosted runners) for the comment.
- `actions/checkout` before this action, so there is a repository to check.
