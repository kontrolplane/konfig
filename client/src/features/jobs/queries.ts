import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { jobInFlight } from '@/features/jobs/rollup'

export const jobKeys = {
  all: ['jobs'] as const,
  list: (page: number) => ['jobs', 'list', page] as const,
  detail: (id: string) => ['jobs', 'detail', id] as const,
}

// Fleet jobs, newest first. Polled while the page is open: a job in flight
// gains returns as agents answer, and a list that only refreshed on navigation
// would show a run as permanently incomplete.
//
// `limit` is a parameter rather than a key segment. The page length is the
// caller's, and it is fixed at one call site, so keying on it would only give
// the same page two cache entries - and features/list-failure.test.tsx seeds
// this key by shape, so widening it is not a local change. It is a parameter at
// all because the view used to spread this factory and then override `queryFn`
// wholesale to get a limit in, which is a copy of the request that silently
// stops following any change made here.
export const jobsQuery = (page = 1, limit?: number) =>
  queryOptions({
    queryKey: jobKeys.list(page),
    queryFn: ({ signal }) => api.jobs.list({ page, limit }, { signal }),
    // Fast only while something on the page is still answering. A page of
    // settled history polled every five seconds was twelve list reads a minute
    // per open tab - each one re-diffed and, whenever any row moved, a
    // re-render of the table - to be told the same rows again. The fast
    // cadence is what a run in flight needs, so it keys on exactly that.
    //
    // Slowed rather than stopped: a schedule or a reactor can fire at any time
    // and lands at the top of page 1, and nothing else tells this page a new
    // job exists (no stream invalidates ['jobs']). So a new run shows up within
    // fifteen seconds instead of five, and the poll after it sees the run in
    // flight and returns to five. No data yet (a first load, or a page whose
    // placeholder is the previous page's rows) counts as active, so the answer
    // that decides the cadence is not itself a slow one.
    refetchInterval: (query) => {
      const items = query.state.data?.items
      return items === undefined || items.some(jobInFlight) ? 5_000 : 15_000
    },
    // The key carries the page, so without this every page change is a fresh
    // query with no data and the whole table blinks to a skeleton on the way to
    // rows it mostly already had. Keeping the previous page's rows and marking
    // them stale (isPlaceholderData) is the §1 answer: a pager that blanks says
    // "page 2 is empty" when it means "page 2 is loading".
    placeholderData: (previous) => previous,
  })

export const jobQuery = (id: string) =>
  queryOptions({
    queryKey: jobKeys.detail(id),
    queryFn: ({ signal }) => api.jobs.get(id, { signal }),
    // A job's results land over milliseconds for an agent and over minutes for
    // an ssh-reached host, so the page polls while any agent is still to answer
    // - but a complete job is history and cannot change again. Polling one
    // forever costs a request every three seconds for as long as a tab sits on
    // a run somebody was reading, and re-renders a page nothing on it can
    // alter. `complete` is the controlplane's own verdict (returns >= targets),
    // so this defers to it rather than re-deriving completeness here and
    // risking a second opinion.
    refetchInterval: (query) => (query.state.data?.complete === true ? false : 3_000),
    // And for the same reason, a complete job is fresh forever. Without this
    // the global 30s staleTime applied, so every focus of the tab and every
    // revisit of a finished run re-downloaded the whole per-agent payload -
    // a thousand results, output and all - to render the same page. The same
    // rule ProfileDryRunResults applies to a finished task. An invalidation
    // still refetches it, since that ignores staleness; an in-flight job keeps
    // the console's 30s default (app/query-client.ts) and the poll above.
    staleTime: (query) => (query.state.data?.complete === true ? Infinity : 30_000),
  })
