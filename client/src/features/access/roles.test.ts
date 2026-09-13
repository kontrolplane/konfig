import { describe, expect, it } from 'vitest'

import { ROLES, ROLE_HELP, grantableRoles, toRole } from './roles'

// The console used to offer `owner` in both role selects to anyone who could see
// them, including admins - and the controlplane refuses an admin who tries it:
// pkg/handlers/invitation.go returns 403 "only an owner can invite an owner" and
// pkg/handlers/organisation.go returns 403 "only an owner can grant the owner
// role". So an admin could fill in the invite form, or walk all the way through
// the "make owner" confirmation, and be answered with nothing but an error
// toast. These assertions are the console's copy of those two server rules; if
// they ever disagree, this is where it shows.
describe('the roles an account may grant', () => {
  it('lets an owner grant every role', () => {
    expect(grantableRoles('owner')).toEqual(ROLES)
  })

  it('withholds owner from an admin, who the controlplane would refuse', () => {
    expect(grantableRoles('admin')).toEqual(['member', 'admin'])
  })

  it('withholds owner from a member too', () => {
    expect(grantableRoles('member')).not.toContain('owner')
  })

  // The /user read has not landed yet: better a select momentarily missing an
  // option than one momentarily offering an option that 403s.
  it('withholds owner while the actor is unknown', () => {
    expect(grantableRoles(undefined)).toEqual(['member', 'admin'])
  })
})

describe('narrowing a value from the select', () => {
  it('accepts the three real roles', () => {
    for (const role of ROLES) expect(toRole(role)).toBe(role)
  })

  it('drops anything else rather than sending it to the controlplane', () => {
    expect(toRole('superuser')).toBeUndefined()
    expect(toRole('')).toBeUndefined()
  })
})

// Every role has a sentence, because the selects, the invite form and the role
// pill all read from this one record; a missing entry would render as a blank
// second line rather than failing.
describe('what each role grants', () => {
  it('is stated for all three', () => {
    for (const role of ROLES) expect(ROLE_HELP[role]?.length ?? 0).toBeGreaterThan(20)
  })
})
