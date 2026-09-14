import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { AuthProvider } from '@/lib/auth'
import type { Role } from '@/lib/api/types'
import { ConvergeNowButton } from './ConvergeNowButton'

// This button dispatches work to a live machine, so what is pinned here is the
// gate in front of it and the copy on it. What cannot be pinned is the in-flight
// behaviour: the confirmation lives in a Radix portal and there is no DOM in
// this test run, so the dialog body never renders. The guarantees that matter
// there - the confirmation naming the host, the confirm button disabled and
// aria-busy for the length of the dispatch, a rejection surfacing in place -
// come from ConfirmDialog being handed `mutateAsync()` rather than `mutate()`,
// and from components/ConfirmDialog.tsx's own tests.

// The account is read out of the `Authorization` cookie, and there is no DOM
// here, so the document is stubbed to the one field auth-session reads. Going
// through the real cookie path rather than standing a second provider over
// AuthContext: the role gate is the thing under test, and the decode is how a
// role actually arrives.
function segment(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const HEADER = segment(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))

function asRole(role: Role | undefined, render: () => string): string {
  const claims: Record<string, unknown> = { user_id: 'u-1' }
  if (role) claims.role = role
  const cookie = `Authorization=${HEADER}.${segment(JSON.stringify(claims))}.not-a-real-signature`

  const had = 'document' in globalThis
  Object.defineProperty(globalThis, 'document', { value: { cookie }, configurable: true })
  try {
    return render()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

function mount(role: Role | undefined): string {
  return asRole(role, () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <ConvergeNowButton agentId="a-1" label="web-01" />
        </AuthProvider>
      </QueryClientProvider>,
    )
  })
}

describe('who is offered a converge', () => {
  // Manager-only on the server. A button that answers 403 is worse than no
  // button: it reads as a fleet operation that failed.
  it('is not rendered for a member', () => {
    expect(mount('member')).toBe('')
  })

  // An unreadable or absent role decodes to 'member' (lib/auth-session.ts), so
  // this is the same gate arriving the other way.
  it('is not rendered for a session with no role claim', () => {
    expect(mount(undefined)).toBe('')
  })

  it('is rendered for an owner and for an admin', () => {
    expect(mount('owner')).toContain('converge now')
    expect(mount('admin')).toContain('converge now')
  })
})

describe('the control at rest', () => {
  const markup = mount('owner')

  // §7: the in-flight verb replaces the label, and disabled travels with
  // aria-busy. Neither is set before a dispatch, which is what makes their
  // presence during one meaningful.
  //
  // The attribute is matched as `disabled=""`, which is how React renders the
  // boolean: a bare `disabled` also appears inside the button's own
  // `disabled:opacity-50` class string.
  it('is neither disabled nor busy before a converge is dispatched', () => {
    expect(markup).not.toContain('disabled=""')
    expect(markup).toContain('aria-busy="false"')
    expect(markup).not.toContain('aria-busy="true"')
    expect(markup).not.toContain('converging')
  })

  // §2: the play glyph repeats the label beside it.
  it('hides its icon from assistive technology', () => {
    expect(markup).toContain('aria-hidden="true"')
  })
})
