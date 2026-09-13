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
// The console's own identity is stamped at build time by vite (see
// `vite.config.ts`), from the same environment the Docker build sets.

export interface BuildInfo {
  version: string
  commit: string
  date: string
  modified?: boolean
  go?: string
  platform?: string
}

// Injected by vite's `define`. Declared with a fallback rather than assumed, so a
// console served by a toolchain that did not define it renders "dev" instead of
// throwing on load — which would be a blank page over a cosmetic feature.
declare const __KONFIG_BUILD__: BuildInfo | undefined

export const consoleBuild: BuildInfo =
  typeof __KONFIG_BUILD__ === 'undefined'
    ? { version: 'dev', commit: 'unknown', date: 'unknown' }
    : __KONFIG_BUILD__

// A version string that names nothing in particular. A development stack is
// legitimately mixed — the console rebuilds on every save, the controlplane does
// not — so these are what makes a comparison meaningless rather than false.
const UNIDENTIFIED = new Set(['', 'dev', 'unknown', 'devel'])

// Typed as a predicate rather than as a plain boolean: it used to return
// `boolean`, so every caller that had just checked it still had to write
// `build!.version` to get past the undefined in the parameter type - two
// non-null assertions inside compareBuilds guarding a condition the line above
// had already established.
export function isIdentified(build: BuildInfo | undefined): build is BuildInfo {
  return !!build && !UNIDENTIFIED.has(build.version.trim().toLowerCase())
}

export type SkewVerdict =
  // Both identified themselves and agree.
  | { kind: 'matched'; version: string }
  // Both identified themselves and disagree. The only case worth a warning.
  //
  // `behind` is which side to redeploy. The warning used to end "redeploy
  // whichever is behind", which handed the one actionable fact in the whole
  // check back to the reader to work out from two version strings - and the
  // direction is derivable whenever both tags are release tags, which is
  // exactly when this verdict fires. `unknown` is the honest answer for tags
  // that are not comparable (a branch build, a date stamp, two spellings of the
  // same numeric version), and the copy falls back to the old wording there.
  | {
      kind: 'skewed'
      console: string
      controlplane: string
      behind: 'console' | 'controlplane' | 'unknown'
    }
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
//
// The first parameter was named `console`, which shadowed the global inside the
// one function in this module most likely to want a log line while being
// debugged. `consoleSide`/`controlplaneSide` rather than `consoleBuild`, because
// this module already exports a `consoleBuild` const and shadowing that would
// trade one invisible shadow for another.
export function compareBuilds(
  consoleSide: BuildInfo | undefined,
  controlplaneSide: BuildInfo | undefined,
): SkewVerdict {
  if (!isIdentified(consoleSide) || !isIdentified(controlplaneSide)) return { kind: 'unknown' }

  const left = consoleSide.version.trim()
  const right = controlplaneSide.version.trim()
  if (left === right) return { kind: 'matched', version: left }
  return { kind: 'skewed', console: left, controlplane: right, behind: behindSide(left, right) }
}

// The numeric segments of a release tag, or null for a tag that is not one.
//
// Deliberately not a semver parser: konfig stamps `v1.5.0`, and anything else -
// a branch name, a date, a commit-ish - should fall out of the comparison
// rather than be guessed at. A pre-release or build suffix is dropped before
// the split, so `v1.5.0-rc1` compares as 1.5.0; two tags that differ only in
// that suffix therefore compare equal and the direction comes back unknown,
// which is the right answer for a pair this cannot order.
function segments(tag: string): number[] | null {
  const core = tag.trim().replace(/^v/i, '').split(/[-+]/)[0]
  if (!core) return null
  const parts = core.split('.').map((part) => Number(part))
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) return null
  return parts
}

// Which of the two tags is the older one, segment by segment. A missing segment
// counts as zero, so v1.5 and v1.5.0 are the same release.
function behindSide(left: string, right: string): 'console' | 'controlplane' | 'unknown' {
  const ours = segments(left)
  const theirs = segments(right)
  if (!ours || !theirs) return 'unknown'

  for (let i = 0; i < Math.max(ours.length, theirs.length); i++) {
    const a = ours[i] ?? 0
    const b = theirs[i] ?? 0
    if (a < b) return 'console'
    if (a > b) return 'controlplane'
  }
  return 'unknown'
}

// What to do about a skew, in words. Lives here rather than in the component
// because two call sites render this warning - the settings card and the
// dashboard banner - and they had already drifted into two wordings of the same
// sentence.
export function skewInstruction(verdict: Extract<SkewVerdict, { kind: 'skewed' }>): string {
  if (verdict.behind === 'console') {
    return 'the console is behind the controlplane — redeploy the console.'
  }
  if (verdict.behind === 'controlplane') {
    return 'the controlplane is behind the console — redeploy the controlplane.'
  }
  return 'redeploy whichever is behind.'
}

// A commit rendered for a human: the short form, and nothing else.
//
// It used to glue " (modified)" onto the same muted, monospaced string. A dirty
// build - one you cannot find in the repository, which is the whole point of
// marking it - was therefore the least visible thing on the card, and the
// string was no longer a commit, so it could not be handed to a copy control.
// The flag is now a Badge the caller renders beside the hash.
export function shortCommit(build: BuildInfo | undefined): string {
  if (!build || !build.commit || build.commit === 'unknown') return 'unknown'
  return build.commit.slice(0, 8)
}

// When the build was made, or null when it did not say.
//
// `date` has been on BuildInfo and in the test fixture since this module was
// written and was never rendered. On a development stack - where both versions
// read "dev" and the skew check deliberately stays quiet - it is the only thing
// that separates a fresh image from a three-week-old one, which is the exact
// failure the header above describes. The guard is for the fallback build,
// whose date is the literal string "unknown": handing that to a Date would
// render "Invalid Date" in a tooltip.
export function buildDate(build: BuildInfo | undefined): string | null {
  const date = build?.date?.trim()
  if (!date || Number.isNaN(Date.parse(date))) return null
  return date
}
