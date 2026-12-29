import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export interface AuditFilter {
  action?: string
  since?: string
  limit: number
  offset: number
}

export const auditKeys = {
  all: ['audit'] as const,
  list: (filter: AuditFilter) => ['audit', 'list', filter] as const,
}

// The audit log, newest first.
//
// Not polled, unlike jobs and events. A job in flight gains returns while you
// watch it, so a stale list is wrong; the audit log is read *after* something
// happened, and a list that reordered itself under a reader mid-review is worse
// than one that needs a refresh. The page offers a refresh instead.
export const auditQuery = (filter: AuditFilter) =>
  queryOptions({
    queryKey: auditKeys.list(filter),
    queryFn: ({ signal }) => api.audit.list(filter, { signal }),
    // Every filter change and every page turn is a new key - `action`, `since`,
    // `limit` and `offset` are all in it - so without this the whole table was
    // replaced by a skeleton on each one. Three rows of grey where twenty-five
    // rows of log had been is a layout change on every interaction, and on a
    // page an operator is reading *down* it also throws away where they were.
    //
    // Keeping the previous answer instead means the page turns by swapping rows
    // in place. The stale reading is marked rather than hidden: the page passes
    // `isPlaceholderData` through to the pager's `busy` and to the loading
    // marker, because "page 2 is loading" and "page 2 is empty" must not look
    // the same.
    //
    // Not `keepPreviousData` (removed in v5), and not a page-level `useState`
    // mirror of the last result, which was the other option and which has to be
    // invalidated by hand on every filter change - the cache already knows.
    placeholderData: (previous) => previous,
  })
