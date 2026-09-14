// The role vocabulary the access pages share, and the link an invitation is.
//
// Both were defined inside views/users/View.tsx, which is also where the invite
// form, the member table and the invitation table lived. Splitting that file
// into its three sections left three call sites for each, so they moved here
// rather than being written out three times - the ROLES array in particular is
// both the select's options and the narrowing below, and two copies of it
// drifting is a select that can offer a role the console then refuses to send.

import type { Member, Role, User } from '@/lib/api/types'

// Least to most privileged, which is the order the select offers them in.
export const ROLES: Role[] = ['member', 'admin', 'owner']

// The select hands back a bare string; narrow it against the roles we offer so
// an unknown value is dropped rather than sent on to the controlplane.
export function toRole(value: string): Role | undefined {
  return ROLES.find((r) => r === value)
}

// Deliberately a function rather than a constant: it reads
// `window.location.origin`, and evaluating that at module load breaks the
// server-rendered tests, which have no window. Every call site builds the link
// inside a handler, where there is one.
export function inviteLink(token: string) {
  return `${window.location.origin}/invite/${token}`
}

// The name to show for a person, and the one to say out loud in a confirmation.
// The email is the fallback because an invited account has no name until they
// sign up, and "remove " with nothing after it is not a question.
export function displayName(m: { first_name: string; last_name: string; email: string }) {
  return [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email
}

// Why a member's role/removal is locked for the current manager, or null if they
// may manage it. Conservative guards: an org must keep at least one owner, and
// only an owner can manage another owner.
//
// These mirror the controlplane, which is the authority:
// handlers.UpdateMemberRole and handlers.RemoveMember both refuse to demote or
// remove the last owner (queries.CountOtherOwners) and refuse to let an admin
// touch an owner. The client copy exists so the control is not offered and then
// refused, not because the server trusts it - two owners in two browser tabs
// could still each try to demote the other, and only the controlplane can
// settle that.
//
// `ownerCount` is counted over the members the console holds, which is one page
// of at most a hundred (see queries.ts). Undercounting owners makes this
// *stricter*, never laxer, which is the direction a guard on "can the
// organisation be left with nobody in charge" has to fail in.
export function lockReason(
  target: Member,
  me: User | undefined,
  ownerCount: number,
): string | null {
  if (target.role === 'owner' && ownerCount <= 1)
    return 'an organisation must keep at least one owner.'
  if (target.role === 'owner' && me?.role !== 'owner')
    return 'only an owner can manage another owner.'
  return null
}

// A role change that has to be asked about before it is sent.
export interface PendingRoleChange {
  id: string
  name: string
  from: Role
  to: Role
}

// Both directions across `owner` are consequential and neither used to be:
// promoting somebody hands them the ability to remove everyone else, this
// account included, and demoting an owner takes that away from someone who has
// it. Each happened on a single click of a select, with nothing between the
// click and the write - the same consequence the remove button has always
// gated behind a dialog. Changes between `member` and `admin` are not gated,
// because both are recoverable by the same control that made them.
export function needsConfirming(change: { from: Role; to: Role }) {
  return change.to === 'owner' || change.from === 'owner'
}

// What the operator is actually about to do, named precisely enough to be worth
// asking. The demotion wording is split because "they lose the ability to
// change roles" is only true of one of the two: an admin keeps every manager
// power except authority over owners (isManager covers both roles), so saying
// otherwise would talk somebody out of a change that does what they wanted.
export function changeCopy(change: { to: Role }) {
  if (change.to === 'owner')
    return {
      title: 'make owner',
      confirmLabel: 'make owner',
      consequence: "owners can change anyone's role and remove any member, including you.",
    }
  return {
    title: 'remove owner access',
    confirmLabel: 'change role',
    consequence:
      change.to === 'admin'
        ? 'they can still manage members and invitations, but no longer other owners.'
        : 'they lose the ability to manage members, invitations and the fleet.',
  }
}
