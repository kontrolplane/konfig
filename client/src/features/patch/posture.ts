import type { Agent } from '@/lib/api/types'

// Reading a fleet's patch posture out of the facts its agents already report.
//
// There is no patch API and there should not be one: the agent reports
// `pending_updates`, `security_updates` and `reboot_required` as facts, which is
// what lets every selector in konfig target them. This module is the console's
// side of that - it turns the fact map into rows and counts, and nothing here
// talks to the network.
//
// The distinction it exists to preserve is **unknown versus zero**. An agent
// whose package manager cannot classify a security update omits the fact rather
// than reporting zero, and the console has to carry that through: a host that
// says nothing must never be counted with the hosts that said "clean", because
// the whole value of this page is being able to say a fleet is patched.

export type PatchState = 'clean' | 'pending' | 'security' | 'reboot' | 'unknown'

export interface PatchRow {
  id: string
  name: string
  status: Agent['status']
  lastSeen: string
  /** null when the host does not report the fact. */
  pending: number | null
  security: number | null
  /** null when the host cannot tell. */
  rebootRequired: boolean | null
  /** The facts the row can be grouped by. */
  facts: Record<string, string>
}

export interface PatchTotals {
  hosts: number
  /** Hosts with at least one security update waiting. */
  security: number
  /** Hosts with updates of any kind waiting. */
  pending: number
  /** Hosts waiting on a restart. */
  reboot: number
  /** Hosts that report no posture at all, which is not the same as clean. */
  unknown: number
  /** Packages waiting across the fleet, summed over the hosts that report. */
  pendingPackages: number
  securityPackages: number
}

// The facts this page reads. Named here so the parsing and the grouping agree
// about what is posture and what is an ordinary fact to group by. A Set because
// groupableFacts asks it once per fact per host, which on a fleet of thousands
// reporting a few dozen facts each is tens of thousands of lookups.
const POSTURE_FACTS = new Set(['pending_updates', 'security_updates', 'reboot_required'])

// One collator for every name and group-key comparison in this module.
// `a.localeCompare(b)` with no arguments is specified as exactly this compare,
// but it builds (or at best looks up) the locale data on every call, and a sort
// calls it n log n times - on a fleet of thousands that is the bulk of the sort's
// cost, re-paid on every ten-second poll.
const byName = new Intl.Collator().compare

/** parseCount reads a fact that should hold a number, or null when it does not. */
//
// A fact is operator-writable, so a non-numeric one is possible and must read
// as "no answer" rather than as NaN propagating into a total.
export function parseCount(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/** parseFlag reads a boolean fact, or null when the host did not report one. */
export function parseFlag(value: string | undefined): boolean | null {
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

export function toRow(agent: Agent): PatchRow {
  const facts = agent.facts ?? {}
  return {
    id: agent.id,
    name: agent.name,
    status: agent.status,
    lastSeen: agent.last_seen,
    pending: parseCount(facts.pending_updates),
    security: parseCount(facts.security_updates),
    rebootRequired: parseFlag(facts.reboot_required),
    facts,
  }
}

/**
 * rowState is the one label a row leads with, worst first: a host with security
 * updates *and* a pending reboot is a security row, because that is the one an
 * operator has to act on first.
 */
export function rowState(row: PatchRow): PatchState {
  if ((row.security ?? 0) > 0) return 'security'
  if (row.rebootRequired === true) return 'reboot'
  if ((row.pending ?? 0) > 0) return 'pending'
  if (row.pending === null && row.rebootRequired === null) return 'unknown'
  return 'clean'
}

/**
 * totals rolls the rows up.
 *
 * `unknown` counts hosts that report no posture at all. They are deliberately
 * not folded into `clean`: an agent too old to send these facts, or one on a
 * package manager konfig cannot count, has not told anybody it is patched.
 */
export function totals(rows: PatchRow[]): PatchTotals {
  const result: PatchTotals = {
    hosts: rows.length,
    security: 0,
    pending: 0,
    reboot: 0,
    unknown: 0,
    pendingPackages: 0,
    securityPackages: 0,
  }

  for (const row of rows) {
    if ((row.security ?? 0) > 0) result.security += 1
    if ((row.pending ?? 0) > 0) result.pending += 1
    if (row.rebootRequired === true) result.reboot += 1
    if (rowState(row) === 'unknown') result.unknown += 1
    result.pendingPackages += row.pending ?? 0
    result.securityPackages += row.security ?? 0
  }

  return result
}

const STATE_ORDER: Record<PatchState, number> = {
  security: 0,
  reboot: 1,
  pending: 2,
  unknown: 3,
  clean: 4,
}

/**
 * sortRows puts what needs doing at the top: security first, then a waiting
 * reboot, then ordinary updates, then the hosts nobody can vouch for, then the
 * clean ones. Within a group, the most packages first, then by name so the order
 * is stable across polls rather than shuffling under the reader.
 */
export function sortRows(rows: PatchRow[]): PatchRow[] {
  // rowState is worked out once per row rather than twice per comparison: the
  // comparator runs n log n times and the state cannot change mid-sort.
  const rank = new Map<PatchRow, number>()
  for (const row of rows) rank.set(row, STATE_ORDER[rowState(row)])

  return [...rows].sort((left, right) => {
    const byState = rank.get(left)! - rank.get(right)!
    if (byState !== 0) return byState
    const bySecurity = (right.security ?? 0) - (left.security ?? 0)
    if (bySecurity !== 0) return bySecurity
    const byPending = (right.pending ?? 0) - (left.pending ?? 0)
    if (byPending !== 0) return byPending
    return byName(left.name, right.name)
  })
}

/**
 * groupableFacts is every fact the fleet reports that is worth grouping by: the
 * posture facts themselves are excluded (grouping "hosts with 4 pending updates"
 * by "4 pending updates" says nothing), and so is any fact that takes a distinct
 * value on every host, which is a list with extra steps.
 */
export function groupableFacts(rows: PatchRow[]): string[] {
  const values = new Map<string, Set<string>>()

  for (const row of rows) {
    for (const [key, value] of Object.entries(row.facts)) {
      if (POSTURE_FACTS.has(key)) continue
      const distinct = values.get(key)
      if (distinct) distinct.add(value)
      else values.set(key, new Set([value]))
    }
  }

  return [...values.entries()]
    .filter(([, distinct]) => distinct.size > 1 && distinct.size < rows.length)
    .map(([key]) => key)
    .sort()
}

export interface PatchGroup {
  key: string
  rows: PatchRow[]
  totals: PatchTotals
}

/**
 * groupRows splits the rows by one fact. A host missing that fact is grouped
 * under a stated "(not reported)" rather than dropped, because a page about what
 * a fleet is waiting on cannot quietly leave hosts out of it.
 */
export function groupRows(rows: PatchRow[], fact: string): PatchGroup[] {
  if (!fact) return [{ key: '', rows: sortRows(rows), totals: totals(rows) }]

  const groups = new Map<string, PatchRow[]>()
  for (const row of rows) {
    const key = row.facts[fact] ?? '(not reported)'
    const grouped = groups.get(key)
    if (grouped) grouped.push(row)
    else groups.set(key, [row])
  }

  return (
    [...groups.entries()]
      .map(([key, grouped]) => ({ key, rows: sortRows(grouped), totals: totals(grouped) }))
      // Worst group first, for the same reason the rows within one are ordered
      // that way: the reader is looking for what to do.
      .sort((left, right) => {
        const bySecurity = right.totals.security - left.totals.security
        if (bySecurity !== 0) return bySecurity
        const byPending = right.totals.pending - left.totals.pending
        if (byPending !== 0) return byPending
        return byName(left.key, right.key)
      })
  )
}

const CSV_COLUMNS = ['host', 'status', 'pending_updates', 'security_updates', 'reboot_required']
const CSV_NEEDS_QUOTING = /[",\n]/

/**
 * toCSV renders the rows for a spreadsheet or a ticket.
 *
 * An unreported fact is an empty cell, never a 0. Exporting a zero would put the
 * console's guess into somebody's compliance evidence, which is the one place a
 * guess does the most damage.
 */
export function toCSV(rows: PatchRow[]): string {
  const cell = (value: string) =>
    CSV_NEEDS_QUOTING.test(value) ? `"${value.replaceAll('"', '""')}"` : value

  const lines = [CSV_COLUMNS.join(',')]
  for (const row of rows) {
    lines.push(
      [
        cell(row.name),
        cell(row.status),
        row.pending === null ? '' : String(row.pending),
        row.security === null ? '' : String(row.security),
        row.rebootRequired === null ? '' : String(row.rebootRequired),
      ].join(','),
    )
  }
  return lines.join('\n') + '\n'
}

// Advisory helpers. They live beside the posture arithmetic because they have the
// same shape - small, pure, and load-bearing for what a reader concludes.

/**
 * cveOf picks the CVE number out of an advisory's aliases.
 *
 * A CVE number is what an operator has in hand; the advisory's own id is what the
 * database calls it. Showing only the second means a reader searching for what
 * they were sent finds nothing.
 */
export function cveOf(aliases: string[] | undefined): string {
  return (aliases ?? []).find((alias) => alias.toUpperCase().startsWith('CVE-')) ?? ''
}

/**
 * Severity is the vocabulary the console reports advisories in, and `unknown` is
 * a member of it rather than the absence of one.
 *
 * Naming it as a type rather than leaving the ranking numbers to be compared at
 * each call site is what keeps the badge, the ordering and any future roll-up
 * agreeing about how many cases there are: a `switch` on a number silently
 * accepts a sixth case nobody handled, a `switch` on this does not compile.
 */
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'

// The words the databases konfig relays actually use. `MODERATE` is OSV and
// GHSA's middle; `IMPORTANT` is Red Hat's word for high, and without it every
// RHSA on a rocky/rhel fleet read as a severity nobody mapped - the neutral
// badge, sorted to the bottom of the table, for the second-worst thing an
// advisory database says.
const SEVERITY_WORDS: Record<string, Severity> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  IMPORTANT: 'high',
  MEDIUM: 'medium',
  MODERATE: 'medium',
  LOW: 'low',
  NEGLIGIBLE: 'low',
}

// The controlplane hands over a CVSS score when the database has no word of its
// own for an advisory: `pickSeverity` in internal/controlplane/advisories emits
// "<type> <score>", so `severity` arrives as `CVSS_V3 9.8`. Read as a word that
// is a word nobody mapped, which meant a 9.8 rendered in the same neutral badge
// as a typo and sorted below every "low" in the table. The bands are CVSS v3's
// own, so this classifies rather than invents.
//
// 0.0 stays unknown rather than becoming "low". CVSS calls it "none", and the
// one thing this module must never do is turn an absent judgement into a
// reassuring one.
function cvssBand(word: string): Severity {
  const score = Number(word.split(/\s+/).pop())
  if (!Number.isFinite(score) || score <= 0 || score > 10) return 'unknown'
  if (score >= 9) return 'critical'
  if (score >= 7) return 'high'
  if (score >= 4) return 'medium'
  return 'low'
}

/**
 * severityOf reads an advisory's severity as one of the five words this console
 * reports in, whatever vocabulary the database it came from uses.
 *
 * Anything it cannot place is `unknown`, which is deliberately not `low`: a
 * severity nobody mapped must not be styled, sorted or read as reassuring.
 */
export function severityOf(severity: string | undefined): Severity {
  const word = (severity ?? '').trim().toUpperCase()
  return SEVERITY_WORDS[word] ?? cvssBand(word)
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  unknown: 0,
}

/**
 * severityRank orders the words advisory databases use, so a table can be read
 * worst-first without knowing every database's vocabulary.
 *
 * An unrecognised word ranks as unknown rather than as low: a severity nobody
 * mapped must not be styled as reassuring.
 */
export function severityRank(severity: string): number {
  return SEVERITY_RANK[severityOf(severity)]
}

/**
 * sortAdvisories reads the table worst-first, which is not the order the
 * controlplane sends.
 *
 * It sends most-affected-hosts first (`attachHosts`, deliberately, so the order
 * is stable across reads) - so a critical on one host sat below a low on twelve,
 * on the one page in the console whose whole job is to lead with what to act on.
 * Severity decides, blast radius breaks the tie, and anything still tied keeps
 * the controlplane's own order because the sort is stable.
 *
 * The rejected alternative was sorting server-side. It is the same arithmetic
 * either way, but the severity vocabulary is what the console reports in - the
 * badge, the ordering and `severityOf` have to agree, and they cannot agree
 * across a process boundary without duplicating this table there too.
 */
export function sortAdvisories<T extends { severity?: string; agents: string[] }>(rows: T[]): T[] {
  // The rank is read once per advisory rather than twice per comparison.
  // severityOf trims, upper-cases and may split a CVSS string, and a fleet-wide
  // report runs to thousands of advisories, so in the comparator that was tens of
  // thousands of string allocations for an answer that cannot change mid-sort.
  const rank = new Map<T, number>()
  for (const row of rows) rank.set(row, severityRank(row.severity ?? ''))

  return [...rows].sort((left, right) => {
    const bySeverity = rank.get(right)! - rank.get(left)!
    if (bySeverity !== 0) return bySeverity
    return right.agents.length - left.agents.length
  })
}

/**
 * anyReported is whether a single host in the fleet has said anything about its
 * patch posture.
 *
 * It is what surfaces outside the patch page gate on. A dashboard tile reading
 * "0 security updates" across a fleet whose agents predate these facts is not a
 * reassuring number, it is a wrong one - so those surfaces show nothing at all
 * rather than a zero nobody can stand behind, and the patch page (which explains
 * coverage properly) is where an operator finds out why.
 */
export function anyReported(rows: PatchRow[]): boolean {
  return rows.some((row) => rowState(row) !== 'unknown')
}
