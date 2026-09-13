// Query factories for invitations: the org's pending list and the public
// single-token preview used by the /invite/$token page.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const invitationKeys = {
  all: ['invitations'] as const,
  preview: (token: string) => ['invitations', 'preview', token] as const,
}

export const INVITATION_PAGE_LIMIT = 100

// Same envelope-keeping as membersQuery: one page at a fixed limit, with the
// total carried alongside it so the view can tell a full page from a complete
// list rather than presenting a truncated slice as the whole of it.
export const invitationsQuery = (enabled: boolean) =>
  queryOptions({
    queryKey: invitationKeys.all,
    queryFn: () => api.invitations.list({ page: 1, limit: INVITATION_PAGE_LIMIT }),
    enabled,
  })

export const invitationPreviewQuery = (token: string) =>
  queryOptions({
    queryKey: invitationKeys.preview(token),
    queryFn: () => api.invitations.preview(token),
    retry: false,
  })
