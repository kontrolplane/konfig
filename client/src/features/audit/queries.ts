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
    queryFn: () => api.audit.list(filter),
  })
