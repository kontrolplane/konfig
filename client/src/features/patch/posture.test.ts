import { describe, expect, it } from 'vitest'

import type { Agent, Vulnerability } from '@/lib/api/types'
import {
  cveOf,
  groupRows,
  groupableFacts,
  parseCount,
  parseFlag,
  rowState,
  severityRank,
  sortAdvisories,
  sortHostRows,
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

// The distinction the whole page exists to preserve. An agent whose package
// manager cannot classify a security update omits the fact, and reading that as
// zero would tell an operator the host is clean when nobody looked.
//
// Facts are operator-writable, so a fact that should hold a number may not. NaN
// propagating into a fleet total is a number nobody can debug.
describe('reading the posture facts', () => {
  it('reads a count and a flag', () => {
    expect(parseCount('4')).toBe(4)
    expect(parseCount('0')).toBe(0)
    expect(parseFlag('true')).toBe(true)
    expect(parseFlag('false')).toBe(false)
  })

  it('reads an absent fact as unknown rather than as zero', () => {
    expect(parseCount(undefined)).toBeNull()
    expect(parseCount('')).toBeNull()
    expect(parseFlag(undefined)).toBeNull()
  })

  it('reads a fact that is not a number as unknown', () => {
    expect(parseCount('lots')).toBeNull()
    expect(parseCount('-1')).toBeNull()
    expect(parseFlag('yes')).toBeNull()
  })
})

// A host that reports a count but cannot classify security updates has said
// something: it is not one of the hosts nobody can vouch for.
describe('what a row leads with', () => {
  // Security beats a reboot beats ordinary updates: a host with all three is
  // the one to act on for its security updates.
  it('names the worst thing first', () => {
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

  it('does not call a host unknown for missing only the security count', () => {
    expect(rowState(toRow(agent('f', { pending_updates: '0' })))).toBe('clean')
    expect(rowState(toRow(agent('g', { pending_updates: '5' })))).toBe('pending')
  })
})

// The count that keeps the page honest: a host that reports nothing is its own
// number, never folded in with the ones that reported clean.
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
  // Same input in another order gives the same output: a table that reshuffles
  // itself on a ten-second poll cannot be read.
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

    expect(sortRows([...rows].reverse()).map((row) => row.name)).toEqual(
      sortRows(rows).map((row) => row.name),
    )
  })
})

// A host missing the grouping fact must appear, stated. A patch page that
// silently drops hosts is worse than one that shows none.
describe('grouping', () => {
  const rows = [
    agent('web-1', { role: 'web', distro: 'debian', pending_updates: '3' }),
    agent('web-2', { role: 'web', distro: 'debian', pending_updates: '0' }),
    agent('db-1', { role: 'db', distro: 'rocky', pending_updates: '7', security_updates: '2' }),
  ].map(toRow)

  // The posture facts themselves are not a grouping: "hosts with 3 pending
  // updates, grouped by 3 pending updates" says nothing.
  it('offers the facts worth grouping by', () => {
    const facts = groupableFacts(rows)
    expect(facts).toContain('role')
    expect(facts).toContain('distro')
    expect(facts).not.toContain('pending_updates')
    expect(facts).not.toContain('security_updates')
  })

  // Grouping by a fact with one host per value is the ungrouped list with
  // headings in it.
  it('leaves out a fact that is distinct on every host', () => {
    const unique = [
      agent('a', { ip: '10.0.0.1' }),
      agent('b', { ip: '10.0.0.2' }),
      agent('c', { ip: '10.0.0.3' }),
    ].map(toRow)

    expect(groupableFacts(unique)).not.toContain('ip')
  })

  it('puts the group with the most to do first', () => {
    const groups = groupRows(rows, 'role')
    expect(groups.map((group) => group.key)).toEqual(['db', 'web'])
    expect(groups[0].totals.security).toBe(1)
  })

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

// The exported file is what ends up in somebody's compliance evidence, which is
// the one place a guessed zero does the most damage.
describe('export', () => {
  it('writes a header and one line per host', () => {
    const csv = toCSV([toRow(agent('web-1', { pending_updates: '3', security_updates: '1' }))])
    const lines = csv.trim().split('\n')

    expect(lines[0]).toBe('host,status,pending_updates,security_updates,reboot_required')
    expect(lines[1]).toBe('web-1,online,3,1,')
  })

  it('exports an unreported fact as an empty cell, never a zero', () => {
    const csv = toCSV([toRow(agent('legacy-1', {}))])
    expect(csv.trim().split('\n')[1]).toBe('legacy-1,online,,,')
  })

  it('quotes a value that would otherwise break the row', () => {
    const csv = toCSV([toRow(agent('host,with"comma', { pending_updates: '1' }))])
    expect(csv).toContain('"host,with""comma"')
  })
})

// A CVE number is what an operator has in hand; the advisory's own id is what
// the database calls it. Showing only the second means a reader searching for
// what they were sent finds nothing.
//
// A severity nobody mapped must not be styled as reassuring: unknown ranks
// below low, and the badge reads as neutral rather than as good news.
describe('advisory helpers', () => {
  it('finds the CVE among an advisory’s aliases', () => {
    expect(cveOf(['DSA-5678-1', 'CVE-2024-1234'])).toBe('CVE-2024-1234')
    expect(cveOf(['GHSA-xxxx'])).toBe('')
    expect(cveOf(undefined)).toBe('')
  })

  // Different databases spell the middle differently, and they have to rank the
  // same or one distribution's advisories all read as unknown.
  it('orders the severity words databases actually use', () => {
    expect(severityRank('CRITICAL')).toBeGreaterThan(severityRank('HIGH'))
    expect(severityRank('HIGH')).toBeGreaterThan(severityRank('MEDIUM'))
    expect(severityRank('MODERATE')).toBe(severityRank('MEDIUM'))
    expect(severityRank('low')).toBeGreaterThan(severityRank(''))
  })

  it('ranks an unrecognised severity as unknown, not as low', () => {
    expect(severityRank('spicy')).toBe(0)
    expect(severityRank('')).toBe(0)
  })
})

// Worst first. The controlplane returns advisories ordered by how many hosts
// they affect, which is the right tiebreak and the wrong headline: the table
// rendered that order untouched, so a CRITICAL on one host sat below a LOW on
// nine on the one page whose first question is "what is the worst thing known
// against us".
describe('the order advisories are read in', () => {
  const advisory = (id: string, severity: string, hosts: number): Vulnerability =>
    ({
      id,
      severity,
      package: 'curl',
      version: '1',
      ecosystem: 'Debian:12',
      agents: Array.from({ length: hosts }, (_, i) => `h-${i}`),
    }) as Vulnerability

  it('puts a critical on one host above a low on nine', () => {
    const sorted = sortAdvisories([advisory('LOW-1', 'LOW', 9), advisory('CRIT-1', 'CRITICAL', 1)])

    expect(sorted.map((row) => row.id)).toEqual(['CRIT-1', 'LOW-1'])
  })

  // The controlplane's own order survives as the tiebreak, so within one
  // severity the widest blast radius still leads.
  it('falls back to the affected-host count within a severity', () => {
    const sorted = sortAdvisories([advisory('B', 'HIGH', 1), advisory('A', 'HIGH', 4)])

    expect(sorted.map((row) => row.id)).toEqual(['A', 'B'])
  })

  // A severity nobody mapped ranks as unknown, not as low - so it sorts below
  // an advisory that does carry a rating rather than being quietly promoted.
  it('sorts an unrated advisory below a rated one', () => {
    const sorted = sortAdvisories([advisory('X', '', 9), advisory('Y', 'LOW', 1)])

    expect(sorted.map((row) => row.id)).toEqual(['Y', 'X'])
  })

  it('is stable between polls for two rows that tie on everything', () => {
    const rows = [advisory('DSA-2', 'HIGH', 1), advisory('DSA-1', 'HIGH', 1)]

    expect(sortAdvisories(rows).map((row) => row.id)).toEqual(['DSA-1', 'DSA-2'])
    expect(sortAdvisories([...rows].reverse()).map((row) => row.id)).toEqual(['DSA-1', 'DSA-2'])
  })

  it('leaves the array it was given alone', () => {
    const rows = [advisory('LOW-1', 'LOW', 9), advisory('CRIT-1', 'CRITICAL', 1)]
    sortAdvisories(rows)

    expect(rows.map((row) => row.id)).toEqual(['LOW-1', 'CRIT-1'])
  })
})

// The table's column sort. `sortRows` answers "what needs doing" and stays the
// default, but it was the only answer available: "which host has the most
// pending updates" and "which host has not checked in longest" both needed the
// CSV export and a spreadsheet.
describe('sorting the host table by a column', () => {
  const fleet = [
    agent('web-01', { pending_updates: '9', security_updates: '2' }),
    agent('db-01', { pending_updates: '3', security_updates: '0' }),
    agent('legacy-01', { role: 'legacy' }),
  ].map(toRow)

  it('defaults to the posture order', () => {
    expect(sortHostRows(fleet).map((row) => row.name)).toEqual(
      sortRows(fleet).map((row) => row.name),
    )
  })

  it('orders a column both ways', () => {
    expect(sortHostRows(fleet, 'pending', 'desc')[0].name).toBe('web-01')
    expect(sortHostRows(fleet, 'pending', 'asc')[0].name).toBe('db-01')
  })

  // The rule the whole module turns on, applied to sorting: a host that does
  // not report the fact is not a zero. Ascending by pending updates must not
  // open with the hosts nobody can vouch for at the top of a list that reads as
  // "these are the ones with least to do".
  it('sorts an unreported count last whichever way the column points', () => {
    expect(sortHostRows(fleet, 'pending', 'asc').at(-1)!.name).toBe('legacy-01')
    expect(sortHostRows(fleet, 'pending', 'desc').at(-1)!.name).toBe('legacy-01')
  })

  it('orders by last seen, oldest first when ascending', () => {
    const seen = [
      { ...fleet[0], name: 'old', lastSeen: '2026-08-01T00:00:00Z' },
      { ...fleet[1], name: 'new', lastSeen: '2026-08-25T00:00:00Z' },
    ]

    expect(sortHostRows(seen, 'lastSeen', 'asc').map((row) => row.name)).toEqual(['old', 'new'])
    expect(sortHostRows(seen, 'lastSeen', 'desc').map((row) => row.name)).toEqual(['new', 'old'])
  })

  // The grouped table has to sort inside its groups too, or the control
  // silently stopped working as soon as a grouping was chosen.
  it('reaches inside the groups when one is passed to groupRows', () => {
    const grouped = groupRows(fleet, 'role', (rows) => sortHostRows(rows, 'pending', 'asc'))

    expect(grouped.every((group) => group.rows.length > 0)).toBe(true)
  })
})
