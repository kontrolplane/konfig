import { describe, expect, it } from 'vitest'

import type { Agent } from '@/lib/api/types'
import {
  anyReported,
  cveOf,
  groupRows,
  groupableFacts,
  parseCount,
  parseFlag,
  rowState,
  severityRank,
  sortRows,
  toCSV,
  toRow,
  totals,
} from './posture'

function agent(name: string, facts: Record<string, string>): Agent {
  return {
    id: name,
    name,
    status: 'online',
    last_seen: '2026-08-25T12:00:00Z',
    facts,
  } as Agent
}

describe('reading the posture facts', () => {
  it('reads a count and a flag', () => {
    expect(parseCount('4')).toBe(4)
    expect(parseCount('0')).toBe(0)
    expect(parseFlag('true')).toBe(true)
    expect(parseFlag('false')).toBe(false)
  })

  // The distinction the whole page exists to preserve. An agent whose package
  // manager cannot classify a security update omits the fact, and reading that
  // as zero would tell an operator the host is clean when nobody looked.
  it('reads an absent fact as unknown rather than as zero', () => {
    expect(parseCount(undefined)).toBeNull()
    expect(parseCount('')).toBeNull()
    expect(parseFlag(undefined)).toBeNull()
  })

  // Facts are operator-writable, so a fact that should hold a number may not.
  // NaN propagating into a fleet total is a number nobody can debug.
  it('reads a fact that is not a number as unknown', () => {
    expect(parseCount('lots')).toBeNull()
    expect(parseCount('-1')).toBeNull()
    expect(parseFlag('yes')).toBeNull()
  })
})

describe('what a row leads with', () => {
  it('names the worst thing first', () => {
    // Security beats a reboot beats ordinary updates: a host with all three is
    // the one to act on for its security updates.
    expect(
      rowState(
        toRow(agent('a', { pending_updates: '9', security_updates: '2', reboot_required: 'true' })),
      ),
    ).toBe('security')
    expect(rowState(toRow(agent('b', { pending_updates: '0', reboot_required: 'true' })))).toBe(
      'reboot',
    )
    expect(rowState(toRow(agent('c', { pending_updates: '3', reboot_required: 'false' })))).toBe(
      'pending',
    )
  })

  it('calls a host that reported nothing unknown, not clean', () => {
    expect(rowState(toRow(agent('d', { role: 'db' })))).toBe('unknown')
  })

  it('calls a host that reported zero clean', () => {
    expect(rowState(toRow(agent('e', { pending_updates: '0', reboot_required: 'false' })))).toBe(
      'clean',
    )
  })

  // A host that reports a count but cannot classify security updates has said
  // something: it is not one of the hosts nobody can vouch for.
  it('does not call a host unknown for missing only the security count', () => {
    expect(rowState(toRow(agent('f', { pending_updates: '0' })))).toBe('clean')
    expect(rowState(toRow(agent('g', { pending_updates: '5' })))).toBe('pending')
  })
})

describe('fleet totals', () => {
  const rows = [
    agent('web-1', { pending_updates: '12', security_updates: '3', reboot_required: 'false' }),
    agent('web-2', { pending_updates: '4', security_updates: '0', reboot_required: 'true' }),
    agent('db-1', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
    agent('legacy-1', { role: 'db' }),
  ].map(toRow)

  it('counts hosts by what they are waiting on', () => {
    const counts = totals(rows)
    expect(counts.hosts).toBe(4)
    expect(counts.security).toBe(1)
    expect(counts.pending).toBe(2)
    expect(counts.reboot).toBe(1)
  })

  // The count that keeps the page honest: a host that reports nothing is its own
  // number, never folded in with the ones that reported clean.
  it('counts the hosts nobody can vouch for separately', () => {
    expect(totals(rows).unknown).toBe(1)
  })

  it('sums the packages across the hosts that report them', () => {
    const counts = totals(rows)
    expect(counts.pendingPackages).toBe(16)
    expect(counts.securityPackages).toBe(3)
  })
})

describe('ordering', () => {
  it('puts what needs doing at the top and is stable across polls', () => {
    const rows = [
      agent('clean-1', { pending_updates: '0', reboot_required: 'false' }),
      agent('silent-1', {}),
      agent('pending-1', { pending_updates: '2', reboot_required: 'false' }),
      agent('reboot-1', { pending_updates: '0', reboot_required: 'true' }),
      agent('security-1', { pending_updates: '9', security_updates: '1' }),
    ].map(toRow)

    expect(sortRows(rows).map((row) => row.name)).toEqual([
      'security-1',
      'reboot-1',
      'pending-1',
      'silent-1',
      'clean-1',
    ])

    // Same input in another order gives the same output: a table that reshuffles
    // itself on a ten-second poll cannot be read.
    expect(sortRows([...rows].reverse()).map((row) => row.name)).toEqual(
      sortRows(rows).map((row) => row.name),
    )
  })
})

describe('grouping', () => {
  const rows = [
    agent('web-1', { role: 'web', distro: 'debian', pending_updates: '3' }),
    agent('web-2', { role: 'web', distro: 'debian', pending_updates: '0' }),
    agent('db-1', { role: 'db', distro: 'rocky', pending_updates: '7', security_updates: '2' }),
  ].map(toRow)

  it('offers the facts worth grouping by', () => {
    const facts = groupableFacts(rows)
    expect(facts).toContain('role')
    expect(facts).toContain('distro')
    // The posture facts themselves are not a grouping: "hosts with 3 pending
    // updates, grouped by 3 pending updates" says nothing.
    expect(facts).not.toContain('pending_updates')
    expect(facts).not.toContain('security_updates')
  })

  it('leaves out a fact that is distinct on every host', () => {
    const unique = [
      agent('a', { ip: '10.0.0.1' }),
      agent('b', { ip: '10.0.0.2' }),
      agent('c', { ip: '10.0.0.3' }),
    ].map(toRow)

    // Grouping by a fact with one host per value is the ungrouped list with
    // headings in it.
    expect(groupableFacts(unique)).not.toContain('ip')
  })

  it('puts the group with the most to do first', () => {
    const groups = groupRows(rows, 'role')
    expect(groups.map((group) => group.key)).toEqual(['db', 'web'])
    expect(groups[0].totals.security).toBe(1)
  })

  // A host missing the grouping fact must appear, stated. A patch page that
  // silently drops hosts is worse than one that shows none.
  it('keeps a host that does not report the grouping fact', () => {
    const groups = groupRows([...rows, toRow(agent('odd-1', {}))], 'role')
    const names = groups.flatMap((group) => group.rows.map((row) => row.name))
    expect(names).toContain('odd-1')
    expect(groups.map((group) => group.key)).toContain('(not reported)')
  })

  it('returns one group when nothing is grouped by', () => {
    const groups = groupRows(rows, '')
    expect(groups).toHaveLength(1)
    expect(groups[0].rows).toHaveLength(3)
  })
})

describe('export', () => {
  it('writes a header and one line per host', () => {
    const csv = toCSV([toRow(agent('web-1', { pending_updates: '3', security_updates: '1' }))])
    const lines = csv.trim().split('\n')

    expect(lines[0]).toBe('host,status,pending_updates,security_updates,reboot_required')
    expect(lines[1]).toBe('web-1,online,3,1,')
  })

  // The exported file is what ends up in somebody's compliance evidence, which
  // is the one place a guessed zero does the most damage.
  it('exports an unreported fact as an empty cell, never a zero', () => {
    const csv = toCSV([toRow(agent('legacy-1', {}))])
    expect(csv.trim().split('\n')[1]).toBe('legacy-1,online,,,')
  })

  it('quotes a value that would otherwise break the row', () => {
    const csv = toCSV([toRow(agent('host,with"comma', { pending_updates: '1' }))])
    expect(csv).toContain('"host,with""comma"')
  })
})

describe('advisory helpers', () => {
  // A CVE number is what an operator has in hand; the advisory's own id is what
  // the database calls it. Showing only the second means a reader searching for
  // what they were sent finds nothing.
  it('finds the CVE among an advisory’s aliases', () => {
    expect(cveOf(['DSA-5678-1', 'CVE-2024-1234'])).toBe('CVE-2024-1234')
    expect(cveOf(['GHSA-xxxx'])).toBe('')
    expect(cveOf(undefined)).toBe('')
  })

  it('orders the severity words databases actually use', () => {
    expect(severityRank('CRITICAL')).toBeGreaterThan(severityRank('HIGH'))
    expect(severityRank('HIGH')).toBeGreaterThan(severityRank('MEDIUM'))
    // Different databases spell the middle differently, and they have to rank
    // the same or one distribution's advisories all read as unknown.
    expect(severityRank('MODERATE')).toBe(severityRank('MEDIUM'))
    expect(severityRank('low')).toBeGreaterThan(severityRank(''))
  })

  // A severity nobody mapped must not be styled as reassuring: unknown ranks
  // below low, and the badge reads as neutral rather than as good news.
  it('ranks an unrecognised severity as unknown, not as low', () => {
    expect(severityRank('spicy')).toBe(0)
    expect(severityRank('')).toBe(0)
  })
})

describe('whether a fleet says anything about its posture', () => {
  // What every surface outside the patch page gates on. A dashboard band reading
  // "0 security updates" across a fleet whose agents predate these facts is not
  // a reassuring number, it is a wrong one.
  it('is false when no host has reported', () => {
    const silent = [agent('a', { role: 'web' }), agent('b', { role: 'db' })].map(toRow)
    expect(anyReported(silent)).toBe(false)
  })

  it('is true as soon as one host has, even reporting clean', () => {
    const mixed = [
      agent('a', { role: 'web' }),
      agent('b', { pending_updates: '0', reboot_required: 'false' }),
    ].map(toRow)
    expect(anyReported(mixed)).toBe(true)
  })

  it('is false for an empty fleet', () => {
    expect(anyReported([])).toBe(false)
  })
})
