import { describe, expect, it } from 'vitest'

import { changeCopy, lockReason, needsConfirming, toRole } from './roles'
import type { Member, Role, User } from '@/lib/api/types'

// The one question on this page that cannot be got wrong: can the console leave
// an organisation with nobody in charge? An org with no owner is an org where
// nobody can grant the owner role back, promote anyone, or remove the person
// who caused it - so it is not a mistake the operator can undo from the
// console at all.
//
// The controlplane is the authority (handlers.UpdateMemberRole and
// handlers.RemoveMember both count the other owners and refuse), and these
// guards exist so the console does not offer a control it knows will be
// refused. They are tested here directly rather than through a render, because
// what matters is the rule and not the pixels: a renderer test would pass on a
// row that happens to be locked for some other reason.

const member = (over: Partial<Member> = {}): Member => ({
  user_id: 'u-2',
  email: 'someone@example.com',
  first_name: 'Some',
  last_name: 'One',
  role: 'member',
  avatar: '',
  ...over,
})

const me = (role: Role): User =>
  ({ id: 'u-1', email: 'me@example.com', role, first_name: '', last_name: '' }) as User

describe('the last owner', () => {
  it('cannot be touched, whoever is asking', () => {
    for (const actor of ['owner', 'admin'] as const) {
      expect(lockReason(member({ role: 'owner' }), me(actor), 1)).toBe(
        'an organisation must keep at least one owner.',
      )
    }
  })

  // The count is what makes it the *last* owner rather than *an* owner: a
  // guard that locked every owner would leave an org unable to demote anyone,
  // which is the opposite failure and just as stuck.
  it('stops being the last one as soon as there is a second', () => {
    expect(lockReason(member({ role: 'owner' }), me('owner'), 2)).toBeNull()
  })

  // Zero is not a number this should ever see - the reader is a member, so
  // there is at least one - but it is what a half-loaded list looks like, and
  // "fewer owners than we can see" has to lock rather than unlock.
  it('locks rather than unlocks when the count is implausible', () => {
    expect(lockReason(member({ role: 'owner' }), me('owner'), 0)).not.toBeNull()
  })
})

describe('an admin', () => {
  // Mirrors the controlplane's "only an owner can change an owner's role": an
  // admin who could demote an owner could demote all of them one at a time,
  // which is the lockout by another route.
  it('cannot manage an owner even when there are several', () => {
    expect(lockReason(member({ role: 'owner' }), me('admin'), 3)).toBe(
      'only an owner can manage another owner.',
    )
  })

  it('can manage everybody else', () => {
    expect(lockReason(member({ role: 'member' }), me('admin'), 3)).toBeNull()
    expect(lockReason(member({ role: 'admin' }), me('admin'), 3)).toBeNull()
  })
})

// The caller's own row never reaches lockReason - the view checks `!isSelf`
// first - which is the other half of the lockout guard and the half a rule
// cannot express: a sole owner would otherwise be free to demote themselves,
// and the count would agree that there was still one owner while it happened.
// The controlplane refuses that too ("you cannot remove yourself").
describe('an unknown role off the select', () => {
  it('is dropped rather than sent on', () => {
    expect(toRole('owner')).toBe('owner')
    expect(toRole('superuser')).toBeUndefined()
    expect(toRole('')).toBeUndefined()
  })
})

describe('which role changes are asked about', () => {
  // Both directions, because both are consequential and only one of them used
  // to be gated. A single click of a select used to demote an owner outright.
  it.each([
    ['member', 'owner'],
    ['admin', 'owner'],
    ['owner', 'admin'],
    ['owner', 'member'],
  ] as const)('confirms %s to %s', (from, to) => {
    expect(needsConfirming({ from, to })).toBe(true)
  })

  // ...and not the ones the same control can undo.
  it.each([
    ['member', 'admin'],
    ['admin', 'member'],
  ] as const)('does not interrupt %s to %s', (from, to) => {
    expect(needsConfirming({ from, to })).toBe(false)
  })
})

// An admin keeps every manager power except authority over owners, so the
// demotion wording has to differ by target. Telling an operator that an admin
// "loses the ability to manage members" would talk them out of the change they
// wanted.
describe('what the confirmation says', () => {
  it('does not claim an admin loses what an admin keeps', () => {
    const toAdmin = changeCopy({ to: 'admin' }).consequence
    const toMember = changeCopy({ to: 'member' }).consequence

    expect(toAdmin).toContain('still manage members')
    expect(toMember).toContain('lose the ability to manage members')
    expect(toAdmin).not.toBe(toMember)
  })

  // A promotion is the one that hands somebody power over the operator asking,
  // which is the fact worth naming in the question.
  it('names who the new owner can act on', () => {
    expect(changeCopy({ to: 'owner' }).consequence).toContain('including you')
  })
})
