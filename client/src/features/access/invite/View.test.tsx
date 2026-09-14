import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import {
  ApiError,
  SERVER_ERROR_MESSAGE,
  TRANSPORT_ERROR_MESSAGE,
  TRANSPORT_STATUS,
} from '@/lib/api'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { invitationKeys } from '@/features/access/invitations'

import { View } from './View'

// /invite/$token is the only page in the console somebody with no account ever
// sees, and it is the first impression of the product for every new colleague.
// Everything it can render is a state of one token, and all of those states are
// "empty-shaped": no rows, no chrome, one paragraph and at most one control.
//
// That is what makes them so easy to collapse, and they were collapsed: three
// dead ends the visitor can act differently on (expired, revoked, already used)
// shared a single "this invitation is no longer valid", and an unreachable
// controlplane read as a bad link. The second is the expensive one - it sends a
// new colleague back to whoever invited them asking for a replacement for a
// link that was never broken.
//
// So this file is a table over every reading the page has, and the assertion
// that matters is not that each contains its own words but that no two of them
// render the same page. `not.toContain` alone cannot hold that: a component
// that throws renders as the empty string inside the router's boundary, and the
// empty string satisfies every `not.toContain` in this file at once.

// A failed read has to stay a failed read. Without `retryOnMount` off, React
// Query optimistically resets a rejected query to pending the moment an
// observer mounts, and every error assertion below would pass against a
// skeleton.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const TOKEN = 'tok_5f3c9a'

const FUTURE = new Date(Date.now() + 7 * 86_400_000).toISOString()
const PAST = new Date(Date.now() - 7 * 86_400_000).toISOString()

// "Acme GmbH" and not "acme": index.css lowercases every h1, and the
// organisation's own name lands inside this page's h1 in six of the readings
// below. §4's motivating case is a person's name surviving that; an
// organisation's name on the page that welcomes a new colleague is the same bug
// with more people looking at it.
const ORG = 'Acme GmbH'

interface Preview {
  status: string
  expires_at?: string
  email?: string
  team_name?: string
}

function invitation({
  status,
  expires_at = FUTURE,
  email = 'new@example.com',
  team_name = '',
}: Preview) {
  return {
    id: 'inv-1',
    organisation_name: ORG,
    email,
    role: 'member',
    team_name,
    token: TOKEN,
    status,
    created_at: PAST,
    expires_at,
  }
}

// A session cookie the console can actually decode. `lib/auth-session` insists
// on three segments and a `user_id` claim, so a hand-written string is read as
// "no account" and the signed-in half of the joinable state would never render.
//
// Built with `btoa` rather than node's `Buffer`: this project carries no
// @types/node, so `Buffer` is a type error here even though it exists at
// runtime. base64url by hand for the same reason `decodeClaims` translates it
// back - `atob` forgives missing '=' padding but not '-' and '_'.
function session(claims: Record<string, unknown>): string {
  const payload = btoa(JSON.stringify(claims))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.signature`
}

const SIGNED_IN = session({
  user_id: 'u-1',
  organisation_id: 'org-old',
  email: 'ops@example.com',
  role: 'member',
})

// There is no jsdom here, so `document` is genuinely absent and AuthProvider
// reads the cookie off it at construction. A bare `{ cookie: '' }` is the
// signed-out reading, which is the one this page exists for; a cookie string is
// how the signed-in readings are stood up.
function withCookie<T>(cookie: string, run: () => T): T {
  const had = 'document' in globalThis
  const previous = had ? (globalThis as { document?: unknown }).document : undefined
  Object.defineProperty(globalThis, 'document', { value: { cookie }, configurable: true })
  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', { value: previous, configurable: true })
    else Reflect.deleteProperty(globalThis as never, 'document')
  }
}

interface Scenario {
  // Seeded into the preview query. `reject` runs the query for real, so the
  // cache lands exactly where a 404 or an unreachable controlplane leaves it
  // rather than in a hand-assembled lookalike.
  data?: ReturnType<typeof invitation>
  reject?: unknown
  cookie?: string
}

async function markupFor({ data, reject, cookie = '' }: Scenario): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (reject !== undefined) {
    await client.prefetchQuery({
      queryKey: invitationKeys.preview(TOKEN),
      queryFn: () => Promise.reject(reject),
    })
  } else if (data) {
    client.setQueryData(invitationKeys.preview(TOKEN), data)
  }

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/invite/$token', component: View }),
      // Both destinations the page links to. The router resolves every `to` at
      // render and an unknown one throws into the boundary, which renders the
      // empty string - and would quietly satisfy every negative assertion here.
      createRoute({ getParentRoute: () => rootRoute, path: '/login' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/invite/${TOKEN}`] }),
  })
  await router.load()

  const markup = withCookie(cookie, () =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>,
    ),
  )

  // The page really rendered. Every `not.toContain` below is worthless without
  // this line.
  expect(markup.length).toBeGreaterThan(500)
  return markup
}

async function render(scenario: Scenario): Promise<string> {
  const markup = await markupFor(scenario)
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

// Every reading the page has, with the phrase that identifies it and the next
// step it is supposed to offer. The next step is the point: these are not seven
// shades of "something is wrong", they are five different things for the
// visitor to do (wait for a new invite, sign in normally, go back to the
// inviter, check the link, try again later) plus the happy path.
const states: {
  name: string
  scenario: Scenario
  says: string
  // A phrase from a *different* reading that must not appear alongside it.
  never: string
}[] = [
  {
    name: 'loading the invitation',
    scenario: {},
    says: 'loading invitation',
    never: 'accept invitation',
  },
  {
    name: 'valid and pending',
    scenario: { data: invitation({ status: 'pending' }), cookie: `Authorization=${SIGNED_IN}` },
    says: 'accept invitation',
    never: 'no longer',
  },
  {
    name: 'expired',
    scenario: { data: invitation({ status: 'expired', expires_at: PAST }) },
    says: 'this invitation expired',
    never: 'accept invitation',
  },
  {
    name: 'already accepted',
    scenario: { data: invitation({ status: 'accepted' }) },
    says: 'already been accepted',
    never: 'accept invitation',
  },
  {
    name: 'revoked by the inviter',
    scenario: { data: invitation({ status: 'revoked' }) },
    says: 'cancelled this invitation',
    never: 'accept invitation',
  },
  {
    name: 'a token the controlplane does not hold',
    scenario: { reject: new ApiError(404, 'invitation not found') },
    says: 'does not match an invitation the controlplane holds',
    never: 'could not reach the controlplane',
  },
  {
    name: 'the controlplane could not be reached',
    scenario: {
      reject: new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport' }),
    },
    says: 'could not reach the controlplane',
    never: 'does not match an invitation',
  },
  {
    name: 'the controlplane answered with something unreadable',
    scenario: { reject: new ApiError(500, SERVER_ERROR_MESSAGE) },
    says: 'not with an invitation this page could read',
    never: 'does not match an invitation',
  },
  {
    name: 'a status this build has never heard of',
    scenario: { data: invitation({ status: 'suspended' }) },
    says: 'a state this console does not recognise',
    never: 'accept invitation',
  },
]

describe.each(states.map((state) => [state.name, state] as const))('%s', (_name, state) => {
  it('renders its own reading', async () => {
    const body = await render(state.scenario)

    expect(body).toContain(state.says)
    expect(body).not.toContain(state.never)
  })
})

describe('the nine readings as a set', () => {
  // The assertion the old page could not pass. Four overlapping `&&` blocks
  // reading five booleans put three unrelated dead ends behind one sentence, so
  // three of these renders were byte-identical apart from a badge.
  it('are all different pages', async () => {
    const bodies = await Promise.all(states.map((state) => render(state.scenario)))

    expect(new Set(bodies).size).toBe(states.length)
  })

  // Two readings at once is worse than the wrong one alone: this page has room
  // for exactly one next step, and the old form could render an error panel
  // above a stale preview - two h1s and two contradictory instructions.
  it('never render two readings at once', async () => {
    for (const state of states) {
      const body = await render(state.scenario)
      const others = states.filter((other) => other.says !== state.says)

      expect(others.filter((other) => body.includes(other.says))).toEqual([])
    }
  })

  // One h1 per page (§2), in every one of them - including the pending state,
  // where the real heading has not arrived yet and an sr-only one stands in so
  // there is something to land on.
  it('each carry exactly one h1', async () => {
    for (const state of states) {
      const markup = await markupFor(state.scenario)

      expect(markup.match(/<h1/g) ?? []).toHaveLength(1)
    }
  })
})

// The accept button creates an account and grants fleet access, so the states
// that must not offer one are the ones worth pinning: an unknown status offering
// it is an invitation to click something that cannot work, and the failure
// arrives after the visitor has already decided to join.
describe('the accept button', () => {
  it('is offered only to a signed-in visitor holding a pending invitation', async () => {
    const markup = await markupFor({
      data: invitation({ status: 'pending' }),
      cookie: `Authorization=${SIGNED_IN}`,
    })

    expect(markup).toContain('accept invitation')
    // §7: disabled and aria-busy are both wired to the mutation, and the label
    // becomes the in-flight verb. Statically the mutation is idle, so this pins
    // the attribute onto the button rather than its value - without it the flag
    // is simply absent and a screen reader hears nothing while the account
    // moves. Matched against the closing tag so the panel's own aria-busy (§2,
    // on the container whose content is swapped) cannot satisfy it.
    expect(markup).toMatch(/aria-busy="false">accept invitation<\/button>/)
    expect(markup).not.toContain('accepting…')
  })

  it('is withheld from every closed status, even signed in', async () => {
    for (const status of ['accepted', 'revoked', 'expired', 'suspended']) {
      const body = await render({
        data: invitation({ status }),
        cookie: `Authorization=${SIGNED_IN}`,
      })

      expect(body).not.toContain('accept invitation')
    }
  })

  // The clock, not the status: an emailed link can sit unread for weeks and the
  // controlplane only stamps `expired` when something touches the row, so a
  // still-`pending` lapsed invitation would otherwise offer a button whose
  // failure the visitor can do nothing about.
  it('is withheld from a pending invitation whose expiry has passed', async () => {
    const body = await render({
      data: invitation({ status: 'pending', expires_at: PAST }),
      cookie: `Authorization=${SIGNED_IN}`,
    })

    expect(body).not.toContain('accept invitation')
    expect(body).toContain('expired')
  })

  // An unparseable expires_at must not expire every invitation the controlplane
  // sends. Every comparison against NaN is false, which is what makes the
  // timestamp check safe to run on a value this code cannot read.
  it('survives an expires_at it cannot parse', async () => {
    const body = await render({
      data: invitation({ status: 'pending', expires_at: 'not a date' }),
      cookie: `Authorization=${SIGNED_IN}`,
    })

    expect(body).toContain('accept invitation')
    expect(body).not.toContain('has expired')
  })
})

// The most likely real bug on this page, and the one with the worst shape: a
// new colleague clicks an invite link, is told to sign in, signs in, and lands
// on a console with no memory of the invitation - while the only copy of the
// link is in an email they now have to go and find again.
describe('signing in to accept', () => {
  it('carries the token through the sign-in round trip', async () => {
    const markup = await markupFor({ data: invitation({ status: 'pending' }) })

    expect(markup).toContain('sign in')
    // Percent-encoded by the router, and validated on the way back in by
    // `safeRedirect` on loginRoute - which is why the value has to be a path on
    // this origin and why encodeURIComponent is what keeps a token holding a
    // slash from producing the protocol-relative "//" that check rejects.
    expect(markup).toContain(`href="/login?redirect=%2Finvite%2F${TOKEN}"`)
  })

  it('does not offer accept to somebody with no session', async () => {
    const body = await render({ data: invitation({ status: 'pending' }) })

    expect(body).toContain('sign in to accept this invitation')
    expect(body).not.toContain('accept invitation')
  })

  // An invitation that has already been used is the other reading with a
  // sign-in in it, and it deliberately does *not* carry the token: coming back
  // here lands on the same dead end. The account exists; the console is where
  // they want to be.
  it('sends an already-accepted visitor to a plain sign-in', async () => {
    const markup = await markupFor({ data: invitation({ status: 'accepted' }) })

    expect(markup).toContain('href="/login"')
    expect(markup).not.toContain('redirect=')
  })
})

// §4. The organisation name, the invitee's address and the signed-in address are
// all somebody else's data, and three of them land inside chrome index.css
// lowercases (h1, badge). `data-verbatim` is the escape hatch, and the bug it
// exists to prevent is documented in index.css with a person's name: "Levi van
// Noort" becoming "levi van noort".
describe('data rendered faithfully', () => {
  it('marks the organisation name verbatim in every reading that names it', async () => {
    for (const status of ['pending', 'accepted', 'revoked', 'expired', 'suspended']) {
      const markup = await markupFor({ data: invitation({ status }) })

      expect(markup).toContain(ORG)
      expect(markup).toMatch(new RegExp(`data-verbatim="true">${ORG}</span>`))
    }
  })

  it("marks an unrecognised status verbatim, because the word is the controlplane's", async () => {
    const markup = await markupFor({ data: invitation({ status: 'Suspended' }) })

    expect(markup).toMatch(/data-verbatim="true">Suspended<\/span>/)
  })

  it('names both addresses when the invitation was sent to somebody else', async () => {
    const markup = await markupFor({
      data: invitation({ status: 'pending', email: 'New.Colleague@Example.com' }),
      cookie: `Authorization=${SIGNED_IN}`,
    })

    // Both verbatim: an address is not our copy, and accepting acts on whoever
    // holds the cookie rather than on the address in the invitation - so an
    // operator who was forwarded a colleague's link has to be able to see that
    // it is their own account about to move.
    expect(markup).toMatch(/data-verbatim="true" class="[^"]*">New\.Colleague@Example\.com<\/span>/)
    expect(markup).toMatch(/data-verbatim="true" class="[^"]*">ops@example\.com<\/span>/)
  })

  // The same address in a different case is the same person, so the warning
  // above must not fire on it. It used to be compared lowercased already; this
  // holds it, because the failure mode is a scary line about the wrong account
  // shown to the right one.
  it('stays quiet when the addresses differ only in case', async () => {
    const body = await render({
      data: invitation({ status: 'pending', email: 'OPS@EXAMPLE.COM' }),
      cookie: `Authorization=${SIGNED_IN}`,
    })

    expect(body).toContain('accept invitation')
    expect(body).not.toContain('you are signed in as')
  })
})

// §9: the token is a route param, so it is whatever was in the URL. This page
// renders for somebody who has never used the product and has no session, so a
// throw here is a blank page as their first impression of it.
describe('a token that is not a token', () => {
  const hostile = [
    'a',
    'x'.repeat(4096),
    'tok/../../etc/passwd',
    'tok%20with%20spaces',
    '../../login',
    '<script>alert(1)</script>',
  ]

  it.each(hostile)('renders a page rather than throwing for %j', async (token) => {
    const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
    await client.prefetchQuery({
      queryKey: invitationKeys.preview(token),
      queryFn: () => Promise.reject(new ApiError(404, 'invitation not found')),
    })

    const rootRoute = createRootRoute()
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({ getParentRoute: () => rootRoute, path: '/invite/$token', component: View }),
        createRoute({ getParentRoute: () => rootRoute, path: '/login' }),
        createRoute({ getParentRoute: () => rootRoute, path: '/' }),
      ]),
      history: createMemoryHistory({
        initialEntries: [`/invite/${encodeURIComponent(token)}`],
      }),
    })
    await router.load()

    const markup = withCookie('', () =>
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <AuthProvider>
            <TooltipProvider>
              <RouterProvider router={router} />
            </TooltipProvider>
          </AuthProvider>
        </QueryClientProvider>,
      ),
    )

    expect(markup.length).toBeGreaterThan(500)
    expect(markup).toContain('invitation not found')
    // Rendered as text, never as markup. The token reaches the page through the
    // router and lands in an href; React escapes it, and this is the assertion
    // that says so out loud.
    expect(markup).not.toContain('<script>')
  })
})
