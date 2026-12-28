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
    queryFn: ({ signal }) =>
      api.invitations.list({ page: 1, limit: 100 }, { signal }).then((r) => r.items),
    enabled,
  })

export const invitationPreviewQuery = (token: string) =>
  queryOptions({
    queryKey: invitationKeys.preview(token),
    queryFn: ({ signal }) => api.invitations.preview(token, { signal }),
    retry: false,
  })

// How one row of the invitation list reads, and whether the link in it is still
// worth anything.
//
// It exists because the list page had no mapping at all: it rendered every row
// the controlplane returned as a live invitation and derived nothing but expiry
// from the timestamp. Today `queries.ListInvitations` filters `status =
// 'pending'` in SQL, so that happens to be almost true - but "almost" is
// carrying two real cases.
//
// The first is here now: the SQL filters on status and *not* on `expires_at`,
// and the controlplane only stamps `expired` when something touches the row, so
// a lapsed link sits in the list still marked `pending`. An operator copying
// that link and handing it over has given somebody a credential that will not
// work, and the console told them it was fine.
//
// The second is the one this is shaped for: `Invitation.status` is a bare
// `string` on the wire (pkg/types has no named type for it, see
// lib/api/types.ts), so a controlplane a version ahead of this console can put
// anything in it. Falling through to "pending" would claim a link still works,
// which is the one reading nobody can check. So the mapping is total and the
// default is `unknown`, which says what the controlplane said and offers
// nothing that depends on understanding it.
export type InvitationStateKind = 'pending' | 'expired' | 'accepted' | 'revoked' | 'unknown'

export interface InvitationState {
  kind: InvitationStateKind
  // Lowercase because it is a status badge, which is chrome - except for
  // `unknown`, which carries the controlplane's own word and so has to be
  // rendered verbatim by the call site.
  label: string
  variant: 'secondary' | 'success' | 'warning' | 'error'
  // Whether the link in this row can still be used by whoever holds it, and so
  // whether there is any point offering to copy it.
  usable: boolean
  // Whether revoking would still change anything. True for `unknown` on
  // purpose: an operator staring at a row this console does not understand
  // should still be able to try to clear it, and the controlplane is the
  // authority on whether that lands.
  revocable: boolean
}

// `status` is typed as the raw string rather than InvitationStatus deliberately:
// narrowing it here would let the compiler promise a totality the wire does not
// have, and the `unknown` branch below would be unreachable code rather than
// the thing this function is for.
export function invitationState(
  invitation: { status: string; expires_at: string },
  now: number = Date.now(),
): InvitationState {
  const expiresAt = new Date(invitation.expires_at).getTime()
  // An unparseable timestamp is not an expiry. Claiming one from NaN would mark
  // a live invitation dead, and `NaN <= now` is false anyway - which is the
  // quiet version of the same bug, so the check is explicit.
  const lapsed = !Number.isNaN(expiresAt) && expiresAt <= now

  // Accepted and revoked outrank the clock. A link that was used, or that
  // somebody pulled, is not "expired": the operator needs to know why it is
  // closed, and an expiry date is the wrong answer to that in both cases.
  if (invitation.status === 'accepted')
    return {
      kind: 'accepted',
      label: 'accepted',
      variant: 'success',
      usable: false,
      revocable: false,
    }

  if (invitation.status === 'revoked')
    return { kind: 'revoked', label: 'revoked', variant: 'error', usable: false, revocable: false }

  if (invitation.status === 'expired' || (invitation.status === 'pending' && lapsed))
    return { kind: 'expired', label: 'expired', variant: 'warning', usable: false, revocable: true }

  if (invitation.status === 'pending')
    return {
      kind: 'pending',
      label: 'pending',
      variant: 'secondary',
      usable: true,
      revocable: true,
    }

  return {
    kind: 'unknown',
    // The controlplane's word, not ours, and an empty one still has to render
    // as something an operator can read.
    label: invitation.status || 'unknown',
    variant: 'secondary',
    usable: false,
    revocable: true,
  }
}
