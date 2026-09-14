// Query factories for invitations: the org's pending list and the public
// single-token preview used by the /invite/$token page.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const invitationKeys = {
  all: ['invitations'] as const,
  preview: (token: string) => ['invitations', 'preview', token] as const,
}

export const invitationsQuery = (enabled: boolean) =>
  queryOptions({
    queryKey: invitationKeys.all,
    queryFn: () => api.invitations.list({ page: 1, limit: 100 }).then((r) => r.items),
    enabled,
  })

export const invitationPreviewQuery = (token: string) =>
  queryOptions({
    queryKey: invitationKeys.preview(token),
    queryFn: () => api.invitations.preview(token),
    retry: false,
  })
