// The three organisation roles, what each one grants, and which of them the
// signed-in account is allowed to hand out.
//
// This used to be a bare `const ROLES: Role[]` at the top of views/users/View.tsx
// with nothing anywhere saying what any of the three words meant - the only
// statement in the whole console was buried in the "make owner" confirmation -
// and with the full list offered to every manager regardless of their own role.

import type { Role } from '@/lib/api/types'

export const ROLES: Role[] = ['member', 'admin', 'owner']

// One sentence per role, in the console's voice, shown under the invite select,
// beside each option, and on the role pill in a member row. Kept together so the
// three places cannot drift into three different accounts of the same rule.
export const ROLE_HELP: Record<Role, string> = {
  member: 'reads agents, config and events. cannot invite anyone or change roles.',
  admin:
    'everything a member can do, plus inviting people, removing members and rotating the agent token.',
  owner: "full control, including changing anyone's role and removing any member - you included.",
}

// The roles `actor` may actually grant. The controlplane refuses to mint an
// owner for anyone who is not one already - pkg/handlers/invitation.go ("only an
// owner can invite an owner") and pkg/handlers/organisation.go ("only an owner
// can grant the owner role"), both 403 - but the console offered the full list
// to admins anyway, so an admin could fill in the invite form, or walk all the
// way through the "make owner" confirmation, and be answered only with an error
// toast. An option that cannot be exercised is better not shown.
//
// An unknown actor (the /user read has not landed yet) gets the narrow list: the
// select is momentarily missing an option rather than momentarily offering one
// that fails.
export function grantableRoles(actorRole: Role | undefined): Role[] {
  return actorRole === 'owner' ? ROLES : ROLES.filter((r) => r !== 'owner')
}

// The select hands back a bare string; narrow it against the roles we offer so
// an unknown value is dropped rather than sent on to the controlplane.
export function toRole(value: string): Role | undefined {
  return ROLES.find((r) => r === value)
}
