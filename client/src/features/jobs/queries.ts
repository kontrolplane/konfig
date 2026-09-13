import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

// The page length the jobs list and the audit log share. It lives here rather
// than on the page because it is part of the cache key: a key that named only
// the page number let a caller asking for 25 rows and a caller taking the
// server's 500-row cap share one entry and serve each other's data.
export const JOBS_PAGE = 25

export const jobKeys = {
  all: ['jobs'] as const,
  list: (page: number, limit: number = JOBS_PAGE) => ['jobs', 'list', page, limit] as const,
  detail: (id: string) => ['jobs', 'detail', id] as const,
}

// Fleet jobs, newest first. Polled while something on the page is still in
// flight: a job in flight gains returns as agents answer, and a list that only
// refreshed on navigation would show a run as permanently incomplete.
//
// Two speeds rather than one, because the page answers two questions. A row
// that has not returned everything it targeted is moving now, and five seconds
// is what makes that readable. A page where every job has settled is history,
// and re-fetching it every five seconds was a request a minute per idle console
// for rows that cannot change - but it is not static either: this list is where
// a colleague's `konfig run`, a schedule and a reactor all land, so it keeps a
// slow poll so new activity still arrives without a reload.
//
// The limit is a parameter rather than an override at the call site: the list
// page used to spread this factory and then replace its queryFn to pass one,
// keeping the factory's key - which is exactly the collision the factory exists
// to prevent.
export const jobsQuery = (page = 1, limit = JOBS_PAGE) =>
  queryOptions({
    queryKey: jobKeys.list(page, limit),
    queryFn: () => api.jobs.list({ page, limit }),
    refetchInterval: (query) =>
      query.state.data?.items.some((job) => !job.complete) ? 5_000 : 30_000,
  })

// One job's per-agent results, polled until it settles. Unconditional before,
// so a job that finished last March was re-fetched every three seconds for as
// long as its tab was open - the single-run orchestration page has always
// stopped when its run settled, and this is the same fact about the same kind
// of object.
export const jobQuery = (id: string) =>
  queryOptions({
    queryKey: jobKeys.detail(id),
    queryFn: () => api.jobs.get(id),
    refetchInterval: (query) => (query.state.data?.complete ? false : 3_000),
  })
