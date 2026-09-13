import { describe, expect, it } from 'vitest'

import { pageTitle, pageTrail } from './navigation'

// The trail is the one route table the console has: the header reads it for the
// breadcrumb, the sidebar reads it to decide which entry is lit, and the tab
// title is its last label. It used to be copied into site-header as
// SEGMENT_ROUTES, and the two copies disagreed about three whole sections -
// which is the drift these tests exist to catch. A crumb that leads nowhere is
// a grouping label and nothing else.

// Where a sidebar entry points. Every one of these must be on the trail of the
// pages it owns, or that entry lights up on none of them.
const SIDEBAR = [
  '/',
  '/agents',
  '/patch',
  '/jobs',
  '/orchestration-runs',
  '/events',
  '/source',
  '/profiles',
  '/values',
  '/modules',
  '/files',
  '/automation',
  '/access/organisation',
  '/access/users',
  '/access/audit',
  '/settings',
  '/documentation',
] as const

const labels = (pathname: string) => pageTrail(pathname).map(([label]) => label)
const routes = (pathname: string) => pageTrail(pathname).map(([, to]) => to)

describe('pageTrail', () => {
  it('names the section a list page belongs to', () => {
    expect(labels('/agents')).toEqual(['fleet', 'agents'])
    expect(labels('/access/audit')).toEqual(['access', 'audit'])
    expect(labels('/')).toEqual(['dashboard'])
  })

  it('gives a detail page its list page, not its entity', () => {
    expect(pageTrail('/agents/web-01')).toEqual(pageTrail('/agents'))
    expect(pageTrail('/jobs/job-1')).toEqual(pageTrail('/jobs'))
    expect(pageTrail('/values/db.password')).toEqual(pageTrail('/values'))
  })

  // The three that had no entry in site-header's copy of this table: their last
  // crumb had no route, so it rendered as an unclickable "you are here" naming
  // the list the operator was not on, and the header offered no way back to it.
  it.each(['/jobs/job-1', '/patch/CVE-2024-0001', '/access/audit'])(
    'carries a route back to the list from %s',
    (pathname) => {
      const trail = pageTrail(pathname)
      expect(trail[trail.length - 1][1]).toBeDefined()
    },
  )

  // The automation entities are top-level routes that are only ever reached
  // through the hub's tabs, so they are mapped back onto the tab they came from
  // - which is what puts "automation" on their trail and lights the sidebar.
  it.each([
    ['/reactors/reactor-1', 'reactors'],
    ['/orchestrations/orch-1', 'orchestrations'],
    ['/schedules/nightly', 'schedules'],
  ])('files %s under the automation tab it is reached from', (pathname, tab) => {
    expect(labels(pathname)).toEqual(['configuration', 'automation', tab])
    expect(routes(pathname)).toContain('/automation')
  })

  it('leaves a grouping label without a route', () => {
    expect(pageTrail('/agents')[0]).toEqual(['fleet'])
  })

  it('says nothing about a path it does not know', () => {
    expect(pageTrail('/nowhere')).toEqual([])
    expect(pageTitle('/nowhere')).toBe('konfig')
  })

  // A prefix is a path segment, not a string: /agents must not claim /agents-v2.
  it('matches whole segments', () => {
    expect(pageTrail('/agentsomething')).toEqual([])
  })
})

describe('sidebar destinations', () => {
  // The sidebar lights the entry whose destination is on the trail. Every entry
  // must therefore be on its own trail, and on exactly one of them - two would
  // mean two entries lit at once.
  it.each(SIDEBAR)('%s is on its own trail', (to) => {
    expect(routes(to)).toContain(to)
  })

  it.each([
    ['/', ['/']],
    ['/agents/web-01', ['/agents']],
    ['/jobs/job-1', ['/jobs']],
    ['/reactors/reactor-1', ['/automation']],
    ['/orchestrations/orch-1', ['/automation']],
    ['/schedules/nightly', ['/automation']],
    ['/automation/schedules', ['/automation']],
    ['/access/audit', ['/access/audit']],
    ['/nowhere', []],
  ])('lights exactly one entry on %s', (pathname, expected) => {
    const lit = SIDEBAR.filter((to) => routes(pathname).includes(to))
    expect(lit).toEqual(expected)
  })
})

describe('pageTitle', () => {
  it('names the page before the product', () => {
    expect(pageTitle('/agents')).toBe('agents · konfig')
    expect(pageTitle('/')).toBe('dashboard · konfig')
  })
})
