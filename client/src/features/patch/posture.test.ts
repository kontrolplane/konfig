import { describe, expect, it } from 'vitest'

import type { Agent, Vulnerability } from '@/lib/api/types'
import {
  anyReported,
  cveOf,
  groupRows,
  groupableFacts,
  parseCount,
  parseFlag,
  rowState,
  severityOf,
  severityRank,
  sortAdvisories,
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
  // The tie-break goes through one cached Intl.Collator rather than
  // localeCompare per comparison, for speed on a large fleet. The two are
  // specified as the same comparison; this pins that the reader sees no
  // difference on the names where locale ordering and code-unit ordering part.
  it('orders tied hosts by name exactly as localeCompare would', () => {
    const names = ['Zeta', 'alpha', 'Émile', 'beta', 'eve', 'web-10', 'web-2', 'Alpha']
    const rows = names.map((name) => toRow(agent(name, {})))

    expect(sortRows(rows).map((row) => row.name)).toEqual(
      [...names].sort((left, right) => left.localeCompare(right)),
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

// severityOf is the vocabulary every advisory surface reports in, so the cases
// worth pinning are the ones a fleet actually produces and nobody thinks of:
// another distribution's word for the same thing, and no word at all.
describe('reading an advisory’s severity', () => {
  it('reads the words the databases konfig relays use', () => {
    expect(severityOf('CRITICAL')).toBe('critical')
    expect(severityOf('High')).toBe('high')
    expect(severityOf(' moderate ')).toBe('medium')
    expect(severityOf('MEDIUM')).toBe('medium')
    expect(severityOf('NEGLIGIBLE')).toBe('low')
  })

  // Red Hat's vocabulary is critical/important/moderate/low, so without
  // `IMPORTANT` every RHSA on a rocky or rhel fleet read as a severity nobody
  // mapped: the neutral badge, sorted below every "low" in the table, for the
  // second-worst thing an advisory database says.
  it('reads red hat’s word for high', () => {
    expect(severityOf('IMPORTANT')).toBe('high')
    expect(severityRank('IMPORTANT')).toBe(severityRank('HIGH'))
  })

  // The controlplane hands over a CVSS score when the database has no word for
  // an advisory (`pickSeverity` emits "<type> <score>"), so this is not a
  // hypothetical shape - it is what a GHSA with no database_specific severity
  // arrives as, and it used to render as unmapped.
  it('bands a cvss score the controlplane fell back to', () => {
    expect(severityOf('CVSS_V3 9.8')).toBe('critical')
    expect(severityOf('CVSS_V3 7.5')).toBe('high')
    expect(severityOf('CVSS_V3 5.3')).toBe('medium')
    expect(severityOf('CVSS_V3 3.1')).toBe('low')
  })

  // Everything else is unknown, and unknown is deliberately not low: a severity
  // nobody mapped must not be styled, sorted or read as reassuring. A CVSS 0.0
  // is "none" in CVSS's own words, which is an absent judgement rather than a
  // mild one.
  it('reads anything it cannot place as unknown rather than as low', () => {
    for (const stated of ['spicy', '', '   ', 'CVSS_V3', 'CVSS_V3 0.0', 'CVSS_V3 11', 'UNKNOWN']) {
      expect(severityOf(stated)).toBe('unknown')
    }
    expect(severityOf(undefined)).toBe('unknown')
    expect(severityRank('CVSS_V3 0.0')).toBeLessThan(severityRank('LOW'))
  })
})

// The table's order is the first thing a reader takes from it, and the
// controlplane's order is by blast radius rather than by severity - so a
// critical on one host arrived below a low on twelve.
describe('ordering the advisories', () => {
  const advisory = (id: string, severity: string, hosts: number): Vulnerability =>
    ({
      id,
      severity,
      package: 'curl',
      version: '1',
      ecosystem: 'Debian:12',
      agents: Array.from({ length: hosts }, (_, i) => `host-${i}`),
    }) as Vulnerability

  it('leads with the worst severity, not the widest blast radius', () => {
    const rows = sortAdvisories([
      advisory('low-on-twelve', 'LOW', 12),
      advisory('critical-on-one', 'CRITICAL', 1),
      advisory('high-on-two', 'HIGH', 2),
    ])

    expect(rows.map((row) => row.id)).toEqual(['critical-on-one', 'high-on-two', 'low-on-twelve'])
  })

  // Equal severity falls back to how much of the fleet is affected, which is the
  // controlplane's own order - and anything still tied keeps it, because the sort
  // is stable and a table that reshuffles on a poll cannot be read.
  it('breaks a tie on how many hosts are affected, stably', () => {
    const rows = [
      advisory('two-hosts', 'HIGH', 2),
      advisory('nine-hosts', 'HIGH', 9),
      advisory('also-two-hosts', 'HIGH', 2),
    ]

    expect(sortAdvisories(rows).map((row) => row.id)).toEqual([
      'nine-hosts',
      'two-hosts',
      'also-two-hosts',
    ])
    expect(sortAdvisories(sortAdvisories(rows))).toEqual(sortAdvisories(rows))
  })

  // A severity nobody mapped is still a real advisory against a real host, so it
  // is in the table - at the bottom, because there is nothing to claim about it,
  // and never dressed as low.
  it('keeps an unmapped severity in the table', () => {
    const rows = sortAdvisories([advisory('unmapped', 'spicy', 1), advisory('low', 'LOW', 1)])

    expect(rows.map((row) => row.id)).toEqual(['low', 'unmapped'])
    expect(rows).toHaveLength(2)
  })

  // Ranks are worked out once per advisory ahead of the sort, keyed on the row
  // itself, so the same row appearing twice must still sort as itself both times.
  it('sorts cvss-scored and repeated rows by their precomputed rank', () => {
    const critical = advisory('scored', 'CVSS_V3 9.8', 1)
    const rows = sortAdvisories([
      advisory('low', 'LOW', 3),
      critical,
      advisory('mid', 'MODERATE', 1),
      critical,
    ])

    expect(rows.map((row) => row.id)).toEqual(['scored', 'scored', 'mid', 'low'])
  })

  it('does not mutate what it was given', () => {
    const rows = [advisory('low', 'LOW', 1), advisory('critical', 'CRITICAL', 1)]
    sortAdvisories(rows)

    expect(rows.map((row) => row.id)).toEqual(['low', 'critical'])
  })
})

// What every surface outside the patch page gates on. A dashboard band reading
// "0 security updates" across a fleet whose agents predate these facts is not a
// reassuring number, it is a wrong one.
describe('whether a fleet says anything about its posture', () => {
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
