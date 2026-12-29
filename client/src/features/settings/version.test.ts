import { describe, expect, it } from 'vitest'
import {
  buildSummary,
  compareBuilds,
  isIdentified,
  isLocalBuild,
  readBuilds,
  readStampedBuild,
  reportedVersion,
  shortCommit,
  type BuildInfo,
  type ControlplaneRead,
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

  it('does not compare commits', () => {
    const left = build('v1.4.0', { commit: 'aaaaaaaa' })
    const right = build('v1.4.0', { commit: 'bbbbbbbb' })
    expect(compareBuilds(left, right).kind).toBe('matched')
  })

  it('ignores surrounding whitespace and case in the identified check', () => {
    expect(compareBuilds(build('  v1.4.0  '), build('v1.4.0')).kind).toBe('matched')
    expect(isIdentified(build('DEV'))).toBe(false)
  })

  // `internal/version/version.go` falls back to the module's embedded version,
  // which is the literal string "(devel)" for a binary built from a working
  // tree. The parentheses walked straight past a bare `devel` lookup, so a
  // stamped console talking to a `go run` controlplane reported skew - on every
  // page load of exactly the development stack this check is written to stay
  // quiet about, which is how a warning becomes furniture.
  it('treats go’s "(devel)" as unstamped', () => {
    expect(isIdentified(build('(devel)'))).toBe(false)
    expect(compareBuilds(build('v1.4.0'), build('(devel)')).kind).toBe('unknown')
    expect(compareBuilds(build('v1.4.0'), build('  (DEVEL) ')).kind).toBe('unknown')
  })

  // ...but only the fully parenthesised form. A release that names itself
  // "v1.4.0 (patched)" has identified itself, and silently declining to compare
  // it would be the console going quiet on the deployments most likely to skew.
  it('does not treat a parenthesised suffix as unstamped', () => {
    expect(isIdentified(build('v1.4.0 (patched)'))).toBe(true)
    expect(compareBuilds(build('v1.4.0'), build('v1.4.0 (patched)')).kind).toBe('skewed')
  })

  // The controlplane's answer is typed but not validated: `version` is whatever
  // came back over the wire. `.trim()` on a number threw out of the middle of
  // the settings page's render, so a controlplane answering `{}` - or a proxy
  // answering with something else entirely - took the whole page down over a
  // cosmetic panel. Malformed is the same standing as unstamped: nothing to
  // compare.
  it('survives a malformed or absent version from the controlplane', () => {
    const malformed = [
      {} as BuildInfo,
      { version: 3 } as unknown as BuildInfo,
      { version: null } as unknown as BuildInfo,
      build('   '),
    ]

    for (const controlplane of malformed) {
      expect(() => compareBuilds(build('v1.4.0'), controlplane)).not.toThrow()
      expect(compareBuilds(build('v1.4.0'), controlplane).kind).toBe('unknown')
      expect(isIdentified(controlplane)).toBe(false)
    }
  })
})

// The three readings the page needs and the two it must never confuse them
// with. A skew check that reports agreement because the request failed points an
// operator at everything except the thing that is wrong; one that explains the
// silence as "a development stack is legitimately mixed" is a check claiming to
// have looked when it has not asked yet.
describe('readBuilds', () => {
  const answered = (build?: BuildInfo): ControlplaneRead => ({ status: 'answered', build })

  it('distinguishes agreement, disagreement and not having asked', () => {
    expect(readBuilds(build('v1.4.0'), answered(build('v1.4.0')))).toEqual({
      kind: 'matched',
      version: 'v1.4.0',
    })
    expect(readBuilds(build('v1.5.0'), answered(build('v1.4.0')))).toEqual({
      kind: 'skewed',
      console: 'v1.5.0',
      controlplane: 'v1.4.0',
    })
    expect(readBuilds(build('v1.4.0'), { status: 'pending' })).toEqual({ kind: 'asking' })
  })

  it.each([
    ['unreachable', 'unreachable'],
    ['not-served', 'not-served'],
    ['refused', 'refused'],
  ] as const)('reports a %s request as itself, never as a comparison', (reason, kind) => {
    const reading = readBuilds(build('v1.4.0'), { status: 'failed', reason })

    expect(reading).toEqual({ kind })
  })

  // The assertion this whole module is for. Every way of not having an answer
  // has to be its own reading, and none of them may be the one that says the
  // two builds agree - including the case where the console itself is stamped
  // and would otherwise have "half" a comparison to report.
  it('never reads as agreement without an answer', () => {
    const stamped = build('v1.4.0')
    const readings: ControlplaneRead[] = [
      { status: 'pending' },
      { status: 'failed', reason: 'unreachable' },
      { status: 'failed', reason: 'not-served' },
      { status: 'failed', reason: 'refused' },
      { status: 'answered', build: undefined },
    ]

    const kinds = readings.map((read) => readBuilds(stamped, read).kind)

    expect(kinds).not.toContain('matched')
    expect(kinds).not.toContain('skewed')
    // ...and each is distinguishable from the others, so the page can say five
    // different things rather than one vague one.
    expect(new Set(kinds).size).toBe(readings.length)
  })

  // An unstamped console is the development case, and it stays quiet whatever
  // the controlplane says - the console rebuilds on every save.
  it('stays quiet when the console cannot identify itself', () => {
    expect(readBuilds(build('dev'), answered(build('v1.4.0'))).kind).toBe('unknown')
    expect(readBuilds(undefined, answered(build('v1.4.0'))).kind).toBe('unknown')
  })
})

// A build with uncommitted changes cannot be found in the repository, which is
// the difference worth marking.
describe('shortCommit', () => {
  it('shortens a commit', () => {
    expect(shortCommit(build('v1', { commit: 'abcdef1234567890' }))).toBe('abcdef12')
  })

  it('marks a build made from a dirty tree', () => {
    expect(shortCommit(build('v1', { commit: 'abcdef1234567890', modified: true }))).toBe(
      'abcdef12 (modified)',
    )
  })

  it('handles a build that knows no commit', () => {
    expect(shortCommit(build('v1', { commit: 'unknown' }))).toBe('unknown')
    expect(shortCommit(undefined)).toBe('unknown')
  })

  // Same reason compareBuilds guards its own field: `commit` arrives off the
  // wire, and `.slice` on a number threw during the settings page's render.
  it('survives a malformed commit', () => {
    expect(shortCommit({ commit: 12345 } as unknown as BuildInfo)).toBe('unknown')
    expect(shortCommit({} as BuildInfo)).toBe('unknown')
  })
})

// A dirty checkout is a local build, not skew: the version string still names a
// release, the code in it is not that release, and two sides can agree on a
// version while running different bytes. It is stated beside the versions and
// deliberately not warned about - the person holding the modified tree is the
// one who modified it.
describe('isLocalBuild', () => {
  it('is true only for a build that says it was modified', () => {
    expect(isLocalBuild(build('v1.4.0', { modified: true }))).toBe(true)
    expect(isLocalBuild(build('v1.4.0', { modified: false }))).toBe(false)
    expect(isLocalBuild(build('v1.4.0'))).toBe(false)
    expect(isLocalBuild(undefined)).toBe(false)
  })

  it('does not make a matching pair read as skew', () => {
    const dirty = build('v1.4.0', { modified: true })

    expect(compareBuilds(build('v1.4.0'), dirty).kind).toBe('matched')
  })
})

// What goes in front of a human is a different question from what can be
// compared: "dev" is a real thing to report and a useless thing to compare.
describe('reportedVersion', () => {
  it('reports what the build said, trimmed', () => {
    expect(reportedVersion(build('  v1.4.0 '))).toBe('v1.4.0')
    expect(reportedVersion(build('dev'))).toBe('dev')
  })

  it('says so when there is nothing to report', () => {
    expect(reportedVersion(undefined)).toBe('not reported')
    expect(reportedVersion(build('   '))).toBe('not reported')
    expect(reportedVersion({} as BuildInfo)).toBe('not reported')
    // Not a string, so not a version - and returning it would have React
    // rendering whatever object a proxy answered with.
    expect(reportedVersion({ version: { tag: 'v1' } } as unknown as BuildInfo)).toBe('not reported')
  })
})

// What "copy build details" puts on the clipboard. It is read by someone about
// to check out a commit, so it carries the full hash, and it must never invent
// a version for a side that did not report one.
describe('buildSummary', () => {
  it('names both sides with their full commits', () => {
    expect(buildSummary(build('v1.2.0'), build('v1.1.0', { commit: 'fedcba9876543210' }))).toBe(
      'console: v1.2.0 (commit abcdef1234567890)\ncontrolplane: v1.1.0 (commit fedcba9876543210)',
    )
  })

  it('says "not reported" for a controlplane it was not told about', () => {
    expect(buildSummary(build('v1.2.0'), undefined)).toBe(
      'console: v1.2.0 (commit abcdef1234567890)\ncontrolplane: not reported (commit unknown)',
    )
  })

  it('marks a modified build and adds the runtime when the controlplane names one', () => {
    const summary = buildSummary(
      build('v1.2.0', { modified: true }),
      build('v1.2.0', { go: 'go1.26.0', platform: 'linux/amd64' }),
    )
    expect(summary).toContain('console: v1.2.0 (commit abcdef1234567890, modified)')
    expect(summary).toContain('controlplane runtime: go1.26.0 linux/amd64')
  })

  // Off the wire, like every other field here: a number where a string belongs
  // must not throw during a click handler any more than during render.
  it('survives a malformed controlplane payload', () => {
    const malformed = { version: 3, commit: 7, go: {}, platform: null } as unknown as BuildInfo
    expect(buildSummary(build('v1.2.0'), malformed)).toContain(
      'controlplane: not reported (commit unknown)',
    )
  })
})

// The console's identity lives in a <meta> tag in index.html rather than in the
// bundle (vite.config.ts says why). Every way of not finding a usable tag has to
// read as the unstamped "dev" build, never throw: this runs at module load, and
// a throw there is a blank console.
describe('readStampedBuild', () => {
  const docWith = (content: string | null) => ({
    querySelector: (selector: string) =>
      selector === 'meta[name="konfig-build"]' && content !== null
        ? ({ getAttribute: (name: string) => (name === 'content' ? content : null) } as Element)
        : null,
  })
  const dev = { version: 'dev', commit: 'unknown', date: 'unknown' }

  it('reads the build the tag carries', () => {
    const stamped = build('v1.4.0', { modified: false })
    expect(readStampedBuild(docWith(JSON.stringify(stamped)))).toEqual(stamped)
  })

  it('falls back to dev with no document, no tag, an empty tag, or a malformed one', () => {
    expect(readStampedBuild(undefined)).toEqual(dev)
    expect(readStampedBuild(docWith(null))).toEqual(dev)
    expect(readStampedBuild(docWith(''))).toEqual(dev)
    expect(readStampedBuild(docWith('{not json'))).toEqual(dev)
    expect(readStampedBuild(docWith('"v1.4.0"'))).toEqual(dev)
    expect(readStampedBuild(docWith('null'))).toEqual(dev)
  })
})
