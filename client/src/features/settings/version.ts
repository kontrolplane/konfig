// What this console was built against, and whether it agrees with the
// controlplane it is talking to.
//
// The failure this closes is named in `cmd/controlplane/version.go`: a field
// added to an API response rendered as "NaN" on every row of the fleet list until
// someone thought to rebuild the image. Nothing was broken enough to error — the
// console asked for a field the older controlplane did not send, got undefined,
// and rendered it — so the only signal was a reader noticing that a number looked
// wrong. Skew between the two halves has to be something the console can say.
//
// The console's own identity is stamped into index.html at build time by vite
// (see `vite.config.ts`), from the same environment the Docker build sets.

export interface BuildInfo {
  version: string
  commit: string
  date: string
  modified?: boolean
  go?: string
  platform?: string
}

const UNSTAMPED: BuildInfo = { version: 'dev', commit: 'unknown', date: 'unknown' }

// Read from the <meta name="konfig-build"> tag vite writes into index.html (see
// `vite.config.ts` for why it is not a `define` any more). Every way of not
// finding it - no document under test, a page served without the tag, a tag
// whose content is not a JSON object - falls back to "dev" rather than throwing
// on load, which would be a blank page over a cosmetic feature.
export function readStampedBuild(doc: Pick<Document, 'querySelector'> | undefined): BuildInfo {
  const content = doc?.querySelector('meta[name="konfig-build"]')?.getAttribute('content')
  if (!content) return UNSTAMPED
  try {
    const parsed: unknown = JSON.parse(content)
    return parsed && typeof parsed === 'object' ? (parsed as BuildInfo) : UNSTAMPED
  } catch {
    return UNSTAMPED
  }
}

export const consoleBuild: BuildInfo = readStampedBuild(
  typeof document === 'undefined' ? undefined : document,
)

// A version string that names nothing in particular. A development stack is
// legitimately mixed — the console rebuilds on every save, the controlplane does
// not — so these are what makes a comparison meaningless rather than false.
const UNIDENTIFIED = new Set(['', 'dev', 'unknown', 'devel'])

// The version a build names, trimmed and ready to show, or '' when it names
// nothing comparable.
//
// Two shapes are normalised here rather than at the call sites:
//
//   - `(devel)`, with the parentheses, is what `debug.ReadBuildInfo` reports for
//     a controlplane built from a working tree (`internal/version/version.go`
//     says so in as many words). A bare `devel` lookup missed it, so a stamped
//     console talking to a `go run` controlplane reported skew on every page
//     load of exactly the development stack this check is written to stay quiet
//     about. Matching only the fully-parenthesised form, not any parenthesis,
//     because `v1.4.0 (patched)` is a build naming itself.
//   - `version` is typed `string` because that is what the controlplane sends,
//     but it arrives off the wire: a controlplane answering `{}` or
//     `{"version": 3}` made `.trim()` throw here, and this module is called
//     during the settings page's render, so a malformed payload took the whole
//     page down over a cosmetic panel.
function identifiedVersion(build: BuildInfo | undefined): string {
  if (typeof build?.version !== 'string') return ''
  const version = build.version.trim()
  const normalised = version
    .replace(/^\(([^)]*)\)$/, '$1')
    .trim()
    .toLowerCase()
  return UNIDENTIFIED.has(normalised) ? '' : version
}

export function isIdentified(build: BuildInfo | undefined): boolean {
  return identifiedVersion(build) !== ''
}

// The version string to put in front of a human, which is not the same question
// as whether it can be compared: "dev" is a real thing to report about a build
// and a useless thing to compare. Absent or malformed reads as not reported
// rather than as an empty cell, which looks like a rendering fault, or as a
// rendered object, which throws.
export function reportedVersion(build: BuildInfo | undefined): string {
  if (typeof build?.version !== 'string') return 'not reported'
  const version = build.version.trim()
  return version === '' ? 'not reported' : version
}

// Whether a build was made from a working tree with uncommitted changes. That is
// a local build, not skew: its version string names a release, but the code in it
// is not that release, and the two sides can agree on a version while running
// different code. Worth saying beside the versions, and worth not warning about —
// the operator holding a modified checkout is the one who made it.
export function isLocalBuild(build: BuildInfo | undefined): boolean {
  return build?.modified === true
}

export type SkewVerdict =
  // Both identified themselves and agree.
  | { kind: 'matched'; version: string }
  // Both identified themselves and disagree. The only case worth a warning.
  | { kind: 'skewed'; console: string; controlplane: string }
  // At least one could not say what it is, so there is nothing to compare.
  | { kind: 'unknown' }

// Compares the two builds.
//
// The rule is deliberately narrow: a warning fires only when *both* sides named a
// real version and the two differ. A development stack would otherwise warn on
// every page load, and a check that fires on every load is one people learn to
// ignore — at which point it no longer works on the day it matters. The same
// argument the config-check action makes for not failing a pull request that
// merely changes configuration.
//
// Commits are deliberately not compared. Two builds of the same release from
// different commits is what a patched deployment looks like, and warning about it
// would fire on exactly the deployments that are being maintained most carefully.
export function compareBuilds(
  console: BuildInfo | undefined,
  controlplane: BuildInfo | undefined,
): SkewVerdict {
  const left = identifiedVersion(console)
  const right = identifiedVersion(controlplane)
  if (!left || !right) return { kind: 'unknown' }

  if (left === right) return { kind: 'matched', version: left }
  return { kind: 'skewed', console: left, controlplane: right }
}

// Why the console has no controlplane build to compare against, at the only
// grain the copy distinguishes.
//
//   unreachable - the request never arrived (ApiError kind 'transport'). The
//                 console knows nothing, and must not imply otherwise.
//   not-served  - a 404. This is the one failure that is really an answer: a
//                 controlplane predating GET /version cannot identify itself,
//                 which is the same standing as an unstamped build and not a
//                 fault to report.
//   refused     - anything else the controlplane said (a 5xx, a body the console
//                 could not read, a proxy in the way).
export type FailureReason = 'unreachable' | 'not-served' | 'refused'

// The controlplane read as the page has it. A struct rather than the query
// object, so the reading below can be exercised without a QueryClient — and so
// this module stays free of `@/lib/api`, which imports `BuildInfo` from here.
export type ControlplaneRead =
  | { status: 'pending' }
  | { status: 'failed'; reason: FailureReason }
  | { status: 'answered'; build?: BuildInfo }

// Every distinguishable reading of the skew check: the three version verdicts
// plus the three ways of having nothing to compare and the one way of not having
// asked yet.
export type BuildReading =
  | SkewVerdict
  | { kind: 'asking' }
  | { kind: 'unreachable' }
  | { kind: 'not-served' }
  | { kind: 'refused' }

// The skew check's §1 branch, in order: in flight, then failed, then compare.
//
// It is a function and not three conditions at the call site because the two
// collapsed readings are the ones that make this feature worse than useless.
// `compareBuilds(consoleBuild, undefined)` answers `unknown`, and `unknown`
// renders as "a development stack is legitimately mixed, so there is nothing to
// compare" — which is a sentence about the *builds*. Said while the request is
// still in flight it is a check that has not run yet reading as a check that ran;
// said after the request failed it is the console explaining away a silence it
// caused. Neither can ever read as agreement, which is the reading that would
// send an operator looking for the NaN somewhere else entirely.
export function readBuilds(console: BuildInfo | undefined, read: ControlplaneRead): BuildReading {
  if (read.status === 'pending') return { kind: 'asking' }
  if (read.status === 'failed') return { kind: read.reason }
  return compareBuilds(console, read.build)
}

// A commit rendered for a human: the short form, and marked when the build had
// uncommitted changes, since that is the difference between a build you can find
// in the repository and one you cannot.
export function shortCommit(build: BuildInfo | undefined): string {
  // typeof rather than a falsy check, for the reason identifiedVersion guards
  // the same way: this field arrives off the wire, and `.slice` on the number a
  // malformed payload carries throws during render.
  if (typeof build?.commit !== 'string' || !build.commit || build.commit === 'unknown') {
    return 'unknown'
  }
  const short = build.commit.slice(0, 8)
  return build.modified ? `${short} (modified)` : short
}

// The build card as plain text, for pasting into a bug report.
//
// The full commit rather than shortCommit's eight characters: a report is read
// by someone about to `git checkout`, and an abbreviated hash is only unique
// until the repository grows. Each side is one line in the same shape so the
// two can be compared by eye in a chat window, and the controlplane line says
// "not reported" for every way of not having been told - the same words the
// card uses - rather than inventing a version for it.
export function buildSummary(
  console: BuildInfo | undefined,
  controlplane: BuildInfo | undefined,
): string {
  const line = (label: string, build: BuildInfo | undefined) => {
    const commit =
      typeof build?.commit === 'string' && build.commit !== '' ? build.commit : 'unknown'
    const modified = isLocalBuild(build) ? ', modified' : ''
    return `${label}: ${reportedVersion(build)} (commit ${commit}${modified})`
  }
  const lines = [line('console', console), line('controlplane', controlplane)]
  const platform = typeof controlplane?.platform === 'string' ? controlplane.platform : ''
  const go = typeof controlplane?.go === 'string' ? controlplane.go : ''
  if (platform || go)
    lines.push(`controlplane runtime: ${[go, platform].filter(Boolean).join(' ')}`)
  return lines.join('\n')
}
