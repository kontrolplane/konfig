import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import type { Job, Page } from '@/lib/api/types'
import { jobQuery, jobsQuery } from './queries'

// The two cadences are functions of the cached answer, so they are asserted
// against a query state directly rather than by waiting on timers in a render.
// Only the one field the functions read; cast through unknown at the call site
// rather than building a whole Query.
type QueryLike<T> = { state: { data?: T } }

function stateOf<T>(data: T | undefined): QueryLike<T> {
  return { state: { data } }
}

function job(over: Partial<Job>): Job {
  return {
    id: 'j-1',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    function: 'command',
    targets: 10,
    created_at: '2026-09-01T10:00:00Z',
    agents: null,
    returned: 10,
    total: 10,
    complete: true,
    failed: 0,
    ...over,
  } as Job
}

function page(items: Job[]): Page<Job> {
  return { items, total: items.length, page: 1, limit: 25 }
}

describe('the jobs list poll', () => {
  const interval = jobsQuery(1, 25).refetchInterval as unknown as (
    query: QueryLike<Page<Job>>,
  ) => number

  it('polls fast while any job on the page is still answering', () => {
    expect(interval(stateOf(page([job({}), job({ id: 'j-2', complete: false })])))).toBe(5_000)
  })

  // Slowed, not stopped: a schedule can fire a new job onto page 1 at any time
  // and nothing else tells the page it exists.
  it('slows down, without stopping, over a page of settled history', () => {
    expect(interval(stateOf(page([job({}), job({ id: 'j-2', failed: 3 })])))).toBe(15_000)
    expect(interval(stateOf(page([])))).toBe(15_000)
  })

  it('stays fast until there is an answer to judge by', () => {
    expect(interval(stateOf<Page<Job>>(undefined))).toBe(5_000)
  })
})

describe('a job detail read', () => {
  const options = jobQuery('j-1')
  const interval = options.refetchInterval as unknown as (query: QueryLike<Job>) => number | false
  const staleTime = options.staleTime as unknown as (query: QueryLike<Job>) => number

  it('stops polling and is fresh forever once the job is complete', () => {
    expect(interval(stateOf(job({ complete: true })))).toBe(false)
    expect(staleTime(stateOf(job({ complete: true })))).toBe(Infinity)
  })

  // Not 0: an in-flight job keeps the console-wide default, so a revisit within
  // it is served from cache and the 3s poll does the refreshing.
  it('keeps polling with the ordinary staleness while it is in flight', () => {
    expect(interval(stateOf(job({ complete: false })))).toBe(3_000)
    expect(staleTime(stateOf(job({ complete: false })))).toBe(30_000)
    expect(staleTime(stateOf<Job>(undefined))).toBe(30_000)
  })
})

// The reads take an optional trailing `{ signal }` (lib/api). A queryFn that
// does not forward Query's signal leaves a request Query has abandoned - a page
// paged away from - downloading and parsing for nobody.
describe('cancellation', () => {
  afterEach(() => vi.restoreAllMocks())

  it("hands Query's abort signal to the read", async () => {
    const list = vi.spyOn(api.jobs, 'list').mockResolvedValue(page([]))
    const get = vi.spyOn(api.jobs, 'get').mockResolvedValue(job({}))
    const { signal } = new AbortController()
    // Only the field the queryFns read, as with QueryLike above.
    type Fn = (context: { signal: AbortSignal }) => Promise<unknown>

    await (jobsQuery(2, 25).queryFn as unknown as Fn)({ signal })
    await (jobQuery('j-1').queryFn as unknown as Fn)({ signal })

    expect(list).toHaveBeenCalledWith({ page: 2, limit: 25 }, { signal })
    expect(get).toHaveBeenCalledWith('j-1', { signal })
  })
})
