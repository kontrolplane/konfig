import { describe, expect, it } from 'vitest'
import {
  compareBuilds,
  isIdentified,
  shortCommit,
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
})
