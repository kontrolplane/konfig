import { describe, expect, it } from 'vitest'

import type { Job, JobAgentResult } from '@/lib/api/types'
import { countText, jobInFlight, jobRollup, resultRank } from './rollup'

// A job is a command fanned out over NATS, so partial success is the normal
// case and it is the reading the console kept getting wrong. Two collapses were
// live at once: the list page counted failures out of `job.agents`, which the
// list endpoint sends as `null`, so it always found none and a run where two
// hosts of a hundred failed sat in the table as a grey "complete"; and a clean
// run was `secondary` grey rather than `success`, so "it worked" and "no
// outcome to report" were the same pill.
//
// These are asserted here rather than through a render because the reading is
// arithmetic over five nullable fields, and the cases that matter (a null
// agents array, a summary that never arrived, a batched wave that has not been
// dispatched) are seeds a page test would have to build a router around.

// The two endpoints disagree about which fields they fill, and that is the
// whole reason this function exists. GET /jobs sends the summary counts and
// `agents: null`; GET /jobs/{id} sends every agent's result and leaves `failed`
// at 0, because controlplane buildJobReport never sets it.
function listed(over: Partial<Job>): Job {
  return {
    id: 'j-1',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    function: 'command',
    targets: 100,
    created_at: '2026-09-01T10:00:00Z',
    agents: null,
    returned: 100,
    total: 100,
    complete: true,
    failed: 0,
    ...over,
  } as Job
}

function result(status: string, id: string): JobAgentResult {
  return { agent_id: id, task_id: `t-${id}`, status } as JobAgentResult
}

function detailed(statuses: string[], over: Partial<Job> = {}): Job {
  const agents = statuses.map((status, i) => result(status, `a-${i}`))
  const answered = agents.filter((a) => a.status === 'completed' || a.status === 'failed').length
  return listed({
    agents,
    returned: answered,
    total: statuses.length,
    complete: answered >= statuses.length,
    // The zero the detail endpoint really sends, so a rollup that trusted it
    // over the rows would be caught here.
    failed: 0,
    ...over,
  })
}

describe('a job where most agents succeeded and a few did not', () => {
  // The assertion the whole file turns on. 98 of 100 is neither a success nor a
  // failure, and rendering it as either is a misreport: "failed" sends an
  // operator to re-run a fleet operation that mostly worked, "complete" hides
  // the two hosts they opened the page for.
  it('reads as neither succeeded nor failed, from the list endpoint', () => {
    const rollup = jobRollup(listed({ failed: 2 }))

    expect(rollup.reading).toBe('mixed')
    expect(rollup.variant).toBe('warning')
    expect(rollup.variant).not.toBe('success')
    expect(rollup.variant).not.toBe('error')
    expect(rollup.label).toBe('2 of 100 failed')
    expect(rollup.detail).toContain('98 succeeded')
  })

  // The same job through the detail endpoint, which sends `failed: 0` and the
  // rows. Both surfaces have to arrive at one reading, or a run reads "2 of 100
  // failed" in the table and "complete" on the page it links to.
  it('reads the same from the detail endpoint, whose failed count is a zero lie', () => {
    const statuses = Array.from({ length: 100 }, (_, i) => (i < 2 ? 'failed' : 'completed'))
    const rollup = jobRollup(detailed(statuses))

    expect(rollup.reading).toBe('mixed')
    expect(rollup.variant).toBe('warning')
    expect(rollup.failed).toBe(2)
    expect(rollup.label).toBe('2 of 100 failed')
  })
})

describe('a job that ran cleanly', () => {
  // `secondary` is the grey `pending`, `offline` and `skipped` wear: it means
  // "no outcome to report". A fan-out that worked across the whole fleet is an
  // outcome, and the best one the page has.
  it('reads as success, not as the neutral grey', () => {
    const rollup = jobRollup(listed({}))

    expect(rollup.reading).toBe('clean')
    expect(rollup.variant).toBe('success')
    expect(rollup.variant).not.toBe('secondary')
    expect(rollup.label).toBe('complete')
  })

  it('says so in the singular for a one-agent trigger job', () => {
    // jobForTrigger records Targets: 1 for every reactor and schedule firing,
    // so this is the most common job in the table.
    const rollup = jobRollup(listed({ targets: 1, total: 1, returned: 1 }))

    expect(rollup.variant).toBe('success')
    expect(rollup.detail).toContain('the one agent')
  })
})

describe('a job where everything failed', () => {
  // Distinct from the mixed reading on purpose: nothing on the fleet did this
  // job's work, which is a different thing to go and look at than two hosts.
  it('reads as a failure rather than as a partial one', () => {
    const rollup = jobRollup(listed({ failed: 100 }))

    expect(rollup.reading).toBe('failed')
    expect(rollup.variant).toBe('error')
    expect(rollup.label).toBe('all 100 failed')
  })
})

describe('a job still in flight', () => {
  it('separates agents that have not answered from agents that failed', () => {
    const rollup = jobRollup(listed({ returned: 40, complete: false }))

    expect(rollup.reading).toBe('in-flight')
    expect(rollup.variant).toBe('info')
    expect(rollup.answered).toBe(40)
    expect(rollup.awaiting).toBe(60)
    expect(rollup.label).toBe('40/100 returned')
  })

  // A failure mid-flight is not the job's verdict: sixty agents are still to
  // answer. It must not read as a finished failure, and it must not hide the
  // failure either.
  it('reports a failure without claiming the job is finished', () => {
    const rollup = jobRollup(listed({ returned: 40, failed: 2, complete: false }))

    expect(rollup.reading).toBe('mixed')
    expect(rollup.variant).toBe('warning')
    expect(rollup.label).toBe('2 failed, 40/100')
    expect(rollup.detail).toContain('in flight')
  })

  // A detail read of a job whose tasks do not exist yet. `agents: []` is not
  // the same value as `agents: null`, and its zero failures are a real zero.
  it('reads an empty agent array as nothing returned yet, not as no summary', () => {
    const rollup = jobRollup(detailed([], { targets: 3, total: 3, returned: 0, complete: false }))

    expect(rollup.reading).toBe('in-flight')
    expect(rollup.failed).toBe(0)
    expect(rollup.awaiting).toBe(3)
  })
})

describe('a job the controlplane said little about', () => {
  // `agents: null` is what the list endpoint actually sends, and the bug it
  // caused was silent: `job.agents.length` crashes, `job.agents !== undefined`
  // passes and then maps over nothing.
  it('survives a null agents array', () => {
    expect(() => jobRollup(listed({ agents: null }))).not.toThrow()
    expect(jobRollup(listed({ agents: null })).reading).toBe('clean')
  })

  // No rows and no summary is not a clean run. `outline` is the one badge
  // variant with no tint: it says "here is what I was told, and I have no
  // reading for it" rather than borrowing a deliberate all-clear's colour.
  it('refuses to invent a reading when no summary arrived', () => {
    const rollup = jobRollup({
      id: 'j-2',
      organisation_id: '0',
      function: 'ping',
      targets: 4,
      created_at: '2026-09-01T10:00:00Z',
    } as Job)

    expect(rollup.reading).toBe('unknown')
    expect(rollup.variant).toBe('outline')
    expect(rollup.variant).not.toBe('success')
    expect(rollup.variant).not.toBe('secondary')
  })

  it('names a job that targeted nothing rather than reading it as complete', () => {
    const rollup = jobRollup(listed({ targets: 0, total: 0, returned: 0 }))

    expect(rollup.reading).toBe('untargeted')
    expect(rollup.variant).not.toBe('success')
  })
})

describe('counts', () => {
  // 0 is a fact: no agent failed. — is the console saying it was not told. The
  // second rendered as the first is the quietest misreport on the page, because
  // it looks exactly like good news.
  it('renders zero as zero and an absent count as an em dash', () => {
    expect(countText(0)).toBe('0')
    expect(countText(undefined)).toBe('—')
    expect(countText(12)).toBe('12')
  })
})

describe('the order results are read in', () => {
  it('puts failures first and clean returns last', () => {
    const ordered = ['completed', 'failed', 'pending', 'running']
      .map((s) => result(s, s))
      .sort((a, b) => resultRank(a) - resultRank(b))
      .map((r) => r.status)

    expect(ordered[0]).toBe('failed')
    expect(ordered[ordered.length - 1]).toBe('completed')
  })

  // A status this console cannot read is not evidence a host is fine, so it
  // sorts ahead of the clean returns rather than with them - the same reasoning
  // as status-variant's untinted fallthrough.
  it('does not bury a status it cannot read among the clean returns', () => {
    expect(resultRank(result('cancelled', 'a'))).toBeLessThan(resultRank(result('completed', 'b')))
    expect(resultRank(result('failed', 'a'))).toBeLessThan(resultRank(result('cancelled', 'b')))
    // A Map, not a bare object: `RANK['constructor']` off the wire would answer
    // with a function and the fallthrough would never run.
    expect(resultRank(result('constructor', 'a'))).toBe(resultRank(result('cancelled', 'b')))
  })

  // The definition of a failed result the CLI uses: an error string counts
  // whatever the status word says. A result sorted and coloured on the status
  // alone let a host that failed sit among the clean returns, on a page whose
  // only job is to say which host broke.
  it('treats an error string as a failure whatever the status says', () => {
    const errored = { ...result('completed', 'a'), error: 'exit status 1' } as JobAgentResult

    expect(resultRank(errored)).toBe(resultRank(result('failed', 'b')))
    expect(jobRollup(detailed(['completed'], { agents: [errored] })).failed).toBe(1)
  })
})

// What the list's poll cadence keys on (jobsQuery), so a wrong answer is either
// a running job that refreshes three times slower than it should or a page of
// history polled as if something were still answering.
describe('whether a job is still in flight', () => {
  it('defers to the controlplane verdict when it sent one', () => {
    expect(jobInFlight(listed({ complete: false, returned: 40 }))).toBe(true)
    expect(jobInFlight(listed({ complete: true }))).toBe(false)
    // Even when the counts disagree: a batched job is not complete until its
    // later waves return, and the verdict is the controlplane's to give.
    expect(jobInFlight(listed({ complete: false, returned: 100 }))).toBe(true)
  })

  it('derives it from the counts when no verdict was sent', () => {
    expect(jobInFlight(listed({ complete: undefined, returned: 40 }))).toBe(true)
    expect(jobInFlight(listed({ complete: undefined, returned: 100 }))).toBe(false)
    expect(jobInFlight(detailed(['completed', 'running'], { complete: undefined }))).toBe(true)
  })

  // A partial run that finished is `mixed` in the rollup, exactly like one still
  // running with a failure in it - which is why this is its own question.
  it('tells a finished partial run apart from a running one', () => {
    expect(jobRollup(listed({ failed: 2 })).reading).toBe('mixed')
    expect(jobInFlight(listed({ failed: 2 }))).toBe(false)
    expect(jobInFlight(listed({ failed: 2, returned: 50, complete: false }))).toBe(true)
  })

  it('has nothing to await for an untargeted job or one with no summary', () => {
    expect(jobInFlight(listed({ total: 0, targets: 0, complete: false }))).toBe(false)
    expect(jobInFlight(listed({ complete: undefined, returned: undefined }))).toBe(false)
  })
})
