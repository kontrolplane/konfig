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

export function isIdentified(build: BuildInfo | undefined): boolean {
  return !!build && !UNIDENTIFIED.has(build.version.trim().toLowerCase())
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
  if (!isIdentified(console) || !isIdentified(controlplane)) return { kind: 'unknown' }

  const left = console!.version.trim()
  const right = controlplane!.version.trim()
  if (left === right) return { kind: 'matched', version: left }
  return { kind: 'skewed', console: left, controlplane: right }
}

// A commit rendered for a human: the short form, and marked when the build had
// uncommitted changes, since that is the difference between a build you can find
// in the repository and one you cannot.
export function shortCommit(build: BuildInfo | undefined): string {
  if (!build || !build.commit || build.commit === 'unknown') return 'unknown'
  const short = build.commit.slice(0, 8)
  return build.modified ? `${short} (modified)` : short
}
