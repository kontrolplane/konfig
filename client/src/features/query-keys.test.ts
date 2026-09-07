import { describe, expect, it } from 'vitest'
import { hashKey, type Query } from '@tanstack/react-query'

import { agentKeys } from './agents/queries'
import { auditKeys } from './audit/queries'
import { fileKeys } from './files/queries'
import { invitationKeys } from './access/invitations'
import { jobKeys } from './jobs/queries'
import { moduleKeys } from './modules/queries'
import { orchestrationKeys } from './orchestrations/queries'
import { organisationKeys } from './access/queries'
import { patchKeys } from './patch/queries'
import { profileKeys } from './profiles/queries'
import { reactorKeys } from './reactors/queries'
import { scheduleKeys } from './schedules/queries'
import { userKeys } from './account/queries'
import { valueKeys } from './values/queries'
import { versionKeys } from './settings/queries'

// Query keys look like the least interesting thing in the console, and they are
// the one part of it with no type checking behind its most important property.
// React Query invalidates by *prefix*: `invalidateQueries({ queryKey: ['jobs'] })`
// clears every key that starts with `['jobs']` and nothing else. So a factory
// that returns `['job-detail', id]` instead of `['jobs', 'detail', id]` compiles,
// renders, and quietly stops refreshing after a mutation - the page keeps showing
// what was true before the operator acted on it.
//
// Nothing else in the suite can catch that: a page test seeds the exact key it
// asserts on, so it agrees with a wrong factory just as happily as a right one.

// prefixes says the relationship React Query actually uses: is `key` inside the
// blast radius of invalidating `prefix`.
const startsWith = (key: readonly unknown[], prefix: readonly unknown[]) =>
  prefix.every((segment, index) => hashKey([key[index]]) === hashKey([segment]))

describe('a list key and its detail keys', () => {
  // Each of these is one mutation away from mattering: renaming a profile
  // invalidates ['profiles'], and the agent's profile card has to be inside that
  // radius or it keeps naming the old one.
  it.each([
    ['agents detail', agentKeys.detail('a-1'), agentKeys.all],
    ['agents tasks', agentKeys.tasks('a-1'), agentKeys.all],
    ['agents state', agentKeys.state('a-1'), agentKeys.all],
    ['jobs list page', jobKeys.list(2), jobKeys.all],
    ['jobs detail', jobKeys.detail('j-1'), jobKeys.all],
    ['audit list', auditKeys.list({ limit: 25, offset: 0 }), auditKeys.all],
    ['orchestration run', orchestrationKeys.run('r-1'), orchestrationKeys.runs],
    ['profiles for an agent', profileKeys.agentProfiles('a-1'), profileKeys.all],
    ['invitation preview', invitationKeys.preview('t-1'), invitationKeys.all],
  ])('%s is invalidated by its list key', (_label, key, prefix) => {
    expect(startsWith(key, prefix)).toBe(true)
  })

  // The other direction, so the test above cannot be satisfied by a factory that
  // returns the same key for everything: two agents are two cache entries, and a
  // page that showed one host's tasks under another host's name would be worse
  // than one that showed none.
  it('keeps one entry per entity', () => {
    expect(hashKey(agentKeys.detail('a-1'))).not.toBe(hashKey(agentKeys.detail('a-2')))
    expect(hashKey(jobKeys.list(1))).not.toBe(hashKey(jobKeys.list(2)))
    expect(hashKey(orchestrationKeys.run('r-1'))).not.toBe(hashKey(orchestrationKeys.run('r-2')))
  })

  // ...and that the three per-agent reads are three entries rather than one. A
  // factory where `tasks` and `state` collided would serve a task list to the
  // state tab, which renders as a host holding nothing.
  it('keeps one entry per read of the same agent', () => {
    const keys = [agentKeys.detail('a-1'), agentKeys.tasks('a-1'), agentKeys.state('a-1')]

    expect(new Set(keys.map(hashKey)).size).toBe(3)
  })
})

// The patch feature is read through `vulnerabilitiesQuery()` with no argument in
// half a dozen places and with an id in one. The no-argument form has to be a
// single stable cache entry, or the advisory panel, the sidebar gate and the
// packages tab each open their own request for the same answer - and each
// resolves the feature switch a beat apart, which is exactly the flicker
// `resolved` exists to prevent.
describe('the advisory report key', () => {
  it('is the same entry whether the id is omitted or empty', () => {
    expect(hashKey(patchKeys.vulnerabilities(undefined))).toBe(
      hashKey(patchKeys.vulnerabilities('')),
    )
  })

  it('is a different entry for a specific advisory', () => {
    expect(hashKey(patchKeys.vulnerabilities('CVE-2024-2398'))).not.toBe(
      hashKey(patchKeys.vulnerabilities(undefined)),
    )
  })
})

// The audit key carries its whole filter, so paging and narrowing are separate
// cache entries rather than one entry being overwritten as the operator moves
// around. The subtle half is that the filter is an object: React Query hashes it
// with sorted keys, so two filters that mean the same thing must be one entry
// however they were assembled.
describe('the audit key', () => {
  const base = { action: 'converge', since: '2026-08-01T00:00:00Z', limit: 25, offset: 0 }

  it('is one entry per distinct filter', () => {
    expect(hashKey(auditKeys.list(base))).not.toBe(hashKey(auditKeys.list({ ...base, offset: 25 })))
    expect(hashKey(auditKeys.list(base))).not.toBe(
      hashKey(auditKeys.list({ ...base, action: 'sync' })),
    )
    expect(hashKey(auditKeys.list(base))).not.toBe(
      hashKey(auditKeys.list({ ...base, since: undefined })),
    )
  })

  it('is the same entry for the same filter written in a different order', () => {
    expect(hashKey(auditKeys.list(base))).toBe(
      hashKey(auditKeys.list({ offset: 0, limit: 25, since: base.since, action: base.action })),
    )
  })
})

// The agent detail header's refresh button invalidates by predicate rather than
// by key, because "everything about this host" spans three factories. Both
// halves of that predicate were fleet-wide once: the button refetched the whole
// cache, so reloading one agent re-fetched the fleet, the orchestration runs and
// the patch inventory with it. The predicate is reproduced here because it is
// the one place a key factory is read by *shape* rather than by name, and
// nothing in the type system ties the two together.
describe('everything cached about one agent', () => {
  const agentId = 'a-1'
  const matches = (queryKey: readonly unknown[]) =>
    queryKey[0] === agentKeys.all[0] && queryKey.includes(agentId)

  it.each([
    ['the detail', agentKeys.detail(agentId)],
    ['the task history', agentKeys.tasks(agentId)],
    ['the desired state', agentKeys.state(agentId)],
    ['the package inventory', patchKeys.inventory(agentId)],
  ])('includes %s', (_label, key) => {
    expect(matches(key)).toBe(true)
  })

  it.each([
    ['the fleet list', agentKeys.all],
    ['another agent', agentKeys.detail('a-2')],
    ['the converge summary', [...agentKeys.all, 'converge-summary'] as const],
    ['the orchestration runs', orchestrationKeys.runs],
    ['the advisory report', patchKeys.vulnerabilities(undefined)],
  ])('leaves %s alone', (_label, key) => {
    expect(matches(key)).toBe(false)
  })

  // The predicate is handed real Query objects, not bare arrays, so this pins
  // that the shape it reads is the one a Query carries.
  it('reads the key off a query rather than a bare array', () => {
    const query = { queryKey: agentKeys.tasks(agentId) } as unknown as Query

    expect(query.queryKey[0] === agentKeys.all[0] && query.queryKey.includes(agentId)).toBe(true)
  })
})

// Two features sharing a root key means one feature's mutation silently
// refetches the other's pages - or worse, one overwrites the other's cache entry
// and a list renders the wrong entity entirely. The roots are asserted as a set
// rather than one by one so adding a feature that reuses a name fails here
// rather than in whichever page notices first.
describe('the top-level namespaces', () => {
  const roots = [
    agentKeys.all,
    auditKeys.all,
    fileKeys.all,
    fileKeys.gitSource,
    invitationKeys.all,
    jobKeys.all,
    moduleKeys.all,
    orchestrationKeys.all,
    orchestrationKeys.runs,
    organisationKeys.members,
    profileKeys.all,
    reactorKeys.all,
    scheduleKeys.all,
    userKeys.current,
    valueKeys.all,
    versionKeys.controlplane,
  ]

  it('are distinct', () => {
    expect(new Set(roots.map(hashKey)).size).toBe(roots.length)
  })

  // Orchestrations and their runs are two lists on two pages, reconciled at
  // different times: a run finishing must not invalidate the declarations, and
  // re-syncing the declarations must not throw away the run history mid-read.
  it('keep orchestrations and their runs apart', () => {
    expect(startsWith(orchestrationKeys.runs, orchestrationKeys.all)).toBe(false)
    expect(startsWith(orchestrationKeys.all, orchestrationKeys.runs)).toBe(false)
  })

  // The git source is not a file, however much the files page reads them side by
  // side: deleting an artifact invalidates ['files'] and must not blow away the
  // source card, whose 404-means-unconfigured read is deliberately not retried.
  it('keep the file store and its git source apart', () => {
    expect(startsWith(fileKeys.gitSource, fileKeys.all)).toBe(false)
  })

  // The organisation's two reads are separate entries under one namespace: the
  // enrolment token is rotated by a mutation that must not discard the member
  // list an admin is halfway through reading.
  it('keep the organisation members and the agent token apart', () => {
    expect(hashKey(organisationKeys.members)).not.toBe(hashKey(organisationKeys.agentToken))
    expect(organisationKeys.members[0]).toBe(organisationKeys.agentToken[0])
  })
})
