import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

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
    queryFn: () => api.jobs.list({ page, limit }),
    refetchInterval: 5_000,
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
    queryFn: () => api.jobs.get(id),
    // A job's results land over milliseconds for an agent and over minutes for
    // an ssh-reached host, so the page polls while any agent is still to answer
    // - but a complete job is history and cannot change again. Polling one
    // forever costs a request every three seconds for as long as a tab sits on
    // a run somebody was reading, and re-renders a page nothing on it can
    // alter. `complete` is the controlplane's own verdict (returns >= targets),
    // so this defers to it rather than re-deriving completeness here and
    // risking a second opinion.
    refetchInterval: (query) => (query.state.data?.complete === true ? false : 3_000),
  })
