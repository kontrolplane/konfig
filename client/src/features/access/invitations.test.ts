import { describe, expect, it } from 'vitest'

import { invitationState } from './invitations'

// The invitations table used to have no status mapping at all: every row the
// controlplane returned rendered as a live invitation, with a working "copy
// link" beside it. Two things make that wrong, and both are what this file
// pins.
//
// The first is the clock. queries.ListInvitations filters `status = 'pending'`
// and says nothing about `expires_at`, and the controlplane only stamps
// `expired` when something touches the row - so a lapsed link sits in the list
// still marked pending. Reading it as pending means handing a colleague a
// credential that will be refused, having told them it was fine.
//
// The second is that `status` is a bare `string` on the wire. A controlplane one
// version ahead can put a word in it this console has never seen, and the one
// answer that must never be guessed is "pending", because that is the reading
// nobody can check until the link fails.

const NOW = Date.parse('2026-09-14T12:00:00Z')
const FUTURE = '2026-09-21T12:00:00Z'
const PAST = '2026-09-07T12:00:00Z'

describe('a pending invitation', () => {
  it('reads as pending while it is still in date', () => {
    const state = invitationState({ status: 'pending', expires_at: FUTURE }, NOW)

    expect(state.kind).toBe('pending')
    expect(state.usable).toBe(true)
  })

  // The case the table was getting wrong, and the reason `usable` exists
  // separately from the label: an expired row must not offer its link.
  it('reads as expired once its timestamp has passed, whatever the status says', () => {
    const state = invitationState({ status: 'pending', expires_at: PAST }, NOW)

    expect(state.kind).toBe('expired')
    expect(state.label).toBe('expired')
    expect(state.usable).toBe(false)
  })

  // ...and the two readings are genuinely different, not merely one string
  // being absent. An expired invitation that renders identically to a live one
  // is the whole bug.
  it('does not read the same as a live one', () => {
    const live = invitationState({ status: 'pending', expires_at: FUTURE }, NOW)
    const lapsed = invitationState({ status: 'pending', expires_at: PAST }, NOW)

    expect(lapsed.label).not.toBe(live.label)
    expect(lapsed.variant).not.toBe(live.variant)
  })

  // Still revocable: an operator looking at a dead row wants it gone, and the
  // controlplane is the authority on whether the write lands.
  it('can still be revoked once it has expired', () => {
    expect(invitationState({ status: 'pending', expires_at: PAST }, NOW).revocable).toBe(true)
  })
})

describe('an invitation that is already closed', () => {
  // Accepted and revoked outrank the clock. "expired" would answer the wrong
  // question: the operator needs to know why the link is closed, and a date is
  // not the reason in either case.
  it.each([
    ['accepted', 'accepted', 'success'],
    ['revoked', 'revoked', 'error'],
  ])('reads %s even when the expiry has also passed', (status, kind, variant) => {
    const state = invitationState({ status, expires_at: PAST }, NOW)

    expect(state.kind).toBe(kind)
    expect(state.variant).toBe(variant)
    expect(state.usable).toBe(false)
    expect(state.revocable).toBe(false)
  })

  it('reads expired when the controlplane says so directly', () => {
    expect(invitationState({ status: 'expired', expires_at: FUTURE }, NOW).kind).toBe('expired')
  })
})

describe('a status this console has never seen', () => {
  // The mapping is total, and the default is never "pending". Falling through
  // to pending would claim a link still works on the strength of a word we did
  // not understand.
  it('does not read as pending', () => {
    const state = invitationState({ status: 'superseded', expires_at: FUTURE }, NOW)

    expect(state.kind).toBe('unknown')
    expect(state.kind).not.toBe('pending')
    expect(state.usable).toBe(false)
  })

  // It says what the controlplane said rather than inventing a word for it, so
  // an operator can at least repeat it to somebody.
  it("shows the controlplane's own word", () => {
    expect(invitationState({ status: 'superseded', expires_at: FUTURE }, NOW).label).toBe(
      'superseded',
    )
  })

  // An empty status is the same unknown, but there is nothing to echo, so the
  // badge still has to say something readable rather than render an empty pill.
  it('falls back to a readable label when the status is empty', () => {
    expect(invitationState({ status: '', expires_at: FUTURE }, NOW).label).toBe('unknown')
  })
})

// `new Date('nonsense').getTime()` is NaN, and every comparison against NaN is
// false - so the quiet version of this bug is an unparseable expiry silently
// reading as "not expired", which is right by accident. The explicit check is
// what makes it right on purpose, and the reading it must not produce is
// "expired": marking a live invitation dead because its timestamp was
// unreadable takes away the link that still works.
describe('an expiry that cannot be parsed', () => {
  it('is not treated as an expiry', () => {
    const state = invitationState({ status: 'pending', expires_at: 'not a date' }, NOW)

    expect(state.kind).toBe('pending')
  })
})
