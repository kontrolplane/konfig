import { describe, expect, it } from 'vitest'
import {
  buildDate,
  compareBuilds,
  isIdentified,
  shortCommit,
  skewInstruction,
  type BuildInfo,
} from '@/features/settings/version'

const build = (version: string, over: Partial<BuildInfo> = {}): BuildInfo => ({
  version,
  commit: 'abcdef1234567890',
  date: '2026-08-16T00:00:00Z',
  ...over,
})

// compareBuilds exists for one case: a console built against an api the
// controlplane does not serve yet renders undefined fields rather than failing,
// so the skew has to be stated. What it must not warn about is a development
// stack, which is legitimately mixed because the console rebuilds on every save
// and the controlplane does not - a warning there would fire on every page load,
// and one that fires constantly is one people stop reading, at which point it
// does not work on the day it matters. Nor two builds of the same release from
// different commits, which is what a patched deployment looks like: warning
// about that would fire on exactly the deployments being maintained most
// carefully.
describe('compareBuilds', () => {
  it('reports agreement when both name the same version', () => {
    expect(compareBuilds(build('v1.4.0'), build('v1.4.0'))).toEqual({
      kind: 'matched',
      version: 'v1.4.0',
    })
  })

  it('reports skew when both name a version and they differ', () => {
    expect(compareBuilds(build('v1.5.0'), build('v1.4.0'))).toEqual({
      kind: 'skewed',
      console: 'v1.5.0',
      controlplane: 'v1.4.0',
      behind: 'controlplane',
    })
  })

  it('says nothing when either side cannot identify itself', () => {
    expect(compareBuilds(build('dev'), build('v1.4.0')).kind).toBe('unknown')
    expect(compareBuilds(build('v1.4.0'), build('dev')).kind).toBe('unknown')
    expect(compareBuilds(build('unknown'), build('unknown')).kind).toBe('unknown')
    expect(compareBuilds(build(''), build('v1.4.0')).kind).toBe('unknown')
    expect(compareBuilds(undefined, build('v1.4.0')).kind).toBe('unknown')
    expect(compareBuilds(build('v1.4.0'), undefined).kind).toBe('unknown')
  })

  // Which side to redeploy is the one actionable fact the check produces, and
  // the warning used to hand it back to the reader as "redeploy whichever is
  // behind". Both sides stamp release tags, so the direction is derivable
  // whenever this verdict fires at all.
  it('names the side that is behind', () => {
    const older = (verdict: ReturnType<typeof compareBuilds>) =>
      verdict.kind === 'skewed' ? verdict.behind : null

    expect(older(compareBuilds(build('v1.5.0'), build('v1.4.0')))).toBe('controlplane')
    expect(older(compareBuilds(build('v1.4.0'), build('v1.5.0')))).toBe('console')
    expect(older(compareBuilds(build('v1.4.2'), build('v1.4.10')))).toBe('console')
    // A missing segment is a zero, so v1.5 and v1.5.1 are still orderable.
    expect(older(compareBuilds(build('v1.5'), build('v1.5.1')))).toBe('console')
  })

  it('refuses to guess a direction it cannot derive', () => {
    const older = (verdict: ReturnType<typeof compareBuilds>) =>
      verdict.kind === 'skewed' ? verdict.behind : null

    // A branch build names no release at all.
    expect(older(compareBuilds(build('main-a1b2c3d'), build('v1.4.0')))).toBe('unknown')
    // Same numeric release, different pre-release suffix: nothing here says
    // which of the two was cut first.
    expect(older(compareBuilds(build('v1.5.0-rc1'), build('v1.5.0-rc2')))).toBe('unknown')
  })

  it('does not compare commits', () => {
    const left = build('v1.4.0', { commit: 'aaaaaaaa' })
    const right = build('v1.4.0', { commit: 'bbbbbbbb' })
    expect(compareBuilds(left, right).kind).toBe('matched')
  })

  it('ignores surrounding whitespace and case in the identified check', () => {
    expect(compareBuilds(build('  v1.4.0  '), build('v1.4.0')).kind).toBe('matched')
    expect(isIdentified(build('DEV'))).toBe(false)
  })
})

// The instruction is what the operator acts on, and it is shared by the settings
// card and the dashboard banner so the two cannot word it differently again.
describe('skewInstruction', () => {
  it('names the side to redeploy', () => {
    expect(
      skewInstruction({
        kind: 'skewed',
        console: 'v1.5.0',
        controlplane: 'v1.4.0',
        behind: 'controlplane',
      }),
    ).toContain('redeploy the controlplane')
    expect(
      skewInstruction({
        kind: 'skewed',
        console: 'v1.4.0',
        controlplane: 'v1.5.0',
        behind: 'console',
      }),
    ).toContain('redeploy the console')
  })

  it('falls back to the old wording when the direction is not derivable', () => {
    expect(
      skewInstruction({
        kind: 'skewed',
        console: 'main-a1b2c3d',
        controlplane: 'v1.5.0',
        behind: 'unknown',
      }),
    ).toBe('redeploy whichever is behind.')
  })
})

// A build with uncommitted changes cannot be found in the repository, which is
// the difference worth marking.
describe('shortCommit', () => {
  it('shortens a commit', () => {
    expect(shortCommit(build('v1', { commit: 'abcdef1234567890' }))).toBe('abcdef12')
  })

  // The dirty flag is a Badge the card renders beside the hash now, not text
  // glued into it: this string is handed to a copy control, so it has to stay a
  // commit.
  it('leaves the dirty flag to the caller', () => {
    expect(shortCommit(build('v1', { commit: 'abcdef1234567890', modified: true }))).toBe(
      'abcdef12',
    )
  })

  it('handles a build that knows no commit', () => {
    expect(shortCommit(build('v1', { commit: 'unknown' }))).toBe('unknown')
    expect(shortCommit(undefined)).toBe('unknown')
  })
})

// The build date was on BuildInfo and in this fixture from the start and was
// never rendered; on a development stack, where both versions read "dev", it is
// the only thing separating a fresh image from a stale one.
describe('buildDate', () => {
  it('returns a date the console can render', () => {
    expect(buildDate(build('v1'))).toBe('2026-08-16T00:00:00Z')
  })

  it('rejects a build that does not know when it was made', () => {
    // The fallback build stamps the literal string "unknown"; handed to a Date
    // that renders "Invalid Date" in a tooltip.
    expect(buildDate(build('dev', { date: 'unknown' }))).toBeNull()
    expect(buildDate(build('dev', { date: '' }))).toBeNull()
    expect(buildDate(undefined)).toBeNull()
  })
})
