import { describe, expect, it } from 'vitest'
import type { FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { View as Organisation } from './views/organisation/View'
import { View as Users } from './views/users/View'
import { organisationKeys } from './queries'
import { invitationKeys } from './invitations'
import { userKeys } from '@/features/account/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// /access/organisation and /access/users render the same members view. They used
// to render it identically: the same lead paragraph, no heading of its own, and
// the breadcrumb as the only clue which of the two you had landed on - so two
// nav entries went to what read as one page, and an operator who bookmarked
// "organisation" could not tell they had.
//
// What separates them now is a title, a description, and one extra card. This
// file pins all three, because they are the only thing distinguishing two routes
// that share a component.

// A failed read must stay a failed read rather than being optimistically reset
// to pending the moment an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const OWNER = { id: 'u-1', email: 'ops@example.com', role: 'owner', first_name: '', last_name: '' }

const MEMBERS = [
  {
    user_id: 'u-1',
    email: 'ops@example.com',
    role: 'owner',
    first_name: 'Ops',
    last_name: 'Person',
  },
]

// A second member, so the table has a row whose controls are not locked out for
// being the reader's own. Their name is mixed-case on purpose: it is the value
// the §4 casing assertions below are about.
const COLLEAGUE = {
  user_id: 'u-2',
  email: 'Levi.van.Noort@Example.COM',
  role: 'member',
  first_name: 'Levi',
  last_name: 'van Noort',
}

const WEEK = 7 * 24 * 60 * 60 * 1000

const invitation = (overrides: Record<string, unknown> = {}) => ({
  id: 'i-1',
  organisation_name: 'acme',
  email: 'new@example.com',
  role: 'member',
  team_name: '',
  token: 'inv-token',
  status: 'pending',
  created_at: new Date(Date.now() - WEEK).toISOString(),
  expires_at: new Date(Date.now() + WEEK).toISOString(),
  ...overrides,
})

interface Options {
  tokenFails?: boolean
  // Leaves the members list and the token field on their first load, with
  // nothing seeded and nothing fetching. `enabled: false` as a client default
  // is what makes that deterministic: it holds a query at `isPending` with a
  // fetchStatus of idle, so the branch under test renders without a request
  // going out to a controlplane that is not there. The factories that set
  // `enabled` themselves are unaffected, which is why the invitations list is
  // still seeded below.
  pending?: boolean
  // Seeded as-is, so a test can hand over an empty list and get the empty
  // reading rather than the data one.
  members?: unknown[]
  membersFail?: boolean
  invitations?: unknown[]
  invitationsFail?: boolean
}

// The raw markup, for the assertions that are about attributes rather than
// words: `data-verbatim` and `type="password"` are invisible once the tags have
// been stripped, and they are the whole point of two of the tests below.
async function markupOf(
  component: FunctionComponent,
  path: string,
  {
    tokenFails = false,
    pending = false,
    members,
    membersFail,
    invitations,
    invitationsFail,
  }: Options = {},
): Promise<string> {
  const client = new QueryClient({
    defaultOptions: { queries: pending ? { ...RETRYLESS, enabled: false } : RETRYLESS },
  })
  client.setQueryData(userKeys.current, OWNER)

  if (pending) {
    client.setQueryData(invitationKeys.all, [])
  } else if (membersFail) {
    await client.prefetchQuery({
      queryKey: organisationKeys.members,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(organisationKeys.members, members ?? MEMBERS)
  }

  if (pending) {
    // seeded above, so the two reads under test are the only pending ones
  } else if (invitationsFail) {
    await client.prefetchQuery({
      queryKey: invitationKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(invitationKeys.all, invitations ?? [])
  }

  if (pending) {
    // left unseeded on purpose: the token field's first load is a state of its
    // own, and an empty box is the reading it must not produce
  } else if (tokenFails) {
    await client.prefetchQuery({
      queryKey: organisationKeys.agentToken,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(organisationKeys.agentToken, 'tok_abcdef0123456789')
  }

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path, component }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: path === '/access/users' ? '/access/organisation' : '/access/users',
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A thrown render becomes an empty string inside the router's boundary, which
  // would satisfy every `not.toContain` below against no page at all.
  expect(markup.length).toBeGreaterThan(500)

  return markup
}

async function render(
  component: FunctionComponent,
  path: string,
  options: Options = {},
): Promise<string> {
  const markup = await markupOf(component, path, options)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

const organisation = () => render(Organisation, '/access/organisation')
const users = () => render(Users, '/access/users')

describe('the two access routes', () => {
  it('name themselves differently', async () => {
    const org = await organisation()
    const people = await users()

    expect(org).toContain('organisation')
    expect(org).toContain("your organisation's members, invitations and agent enrolment token")

    expect(people).toContain('users')
    expect(people).toContain('people in your organisation and their access')
  })

  // The stronger form of the test above, and the one that would have caught the
  // original state: it is not enough that each page contains its own words, the
  // two pages have to be distinguishable from each other. Two routes rendering
  // byte-identical pages is the bug, whatever either of them says.
  it('do not render the same page', async () => {
    expect(await organisation()).not.toBe(await users())
  })

  // The enrolment token is a credential, and which page carries it is a
  // deliberate choice rather than an accident of sharing a component: it belongs
  // with the organisation, not with the list of people.
  it('put the agent enrolment token on the organisation page only', async () => {
    expect(await organisation()).toContain('agent enrolment token')
    expect(await users()).not.toContain('agent enrolment token')
  })

  // Both render the membership, because that is the part they genuinely share.
  it('both show the membership', async () => {
    for (const body of [await organisation(), await users()]) {
      expect(body).toContain('members')
      expect(body).toContain('ops@example.com')
      expect(body).toContain('1 person in your organisation')
    }
  })
})

// A token field that renders blank reads as "this organisation has no token
// yet", which sends an operator to regenerate one - and regenerating invalidates
// the real token every host still holding it is enrolling with. The failure has
// to say so, and it has to withhold the button that would do the damage.
describe('the agent token when it could not be read', () => {
  it('says the request failed rather than showing an empty field', async () => {
    const body = await render(Organisation, '/access/organisation', { tokenFails: true })

    expect(body).toContain('could not load the agent token')
    expect(body).toContain('the request to the controlplane failed')
  })

  it('withholds regenerate, reveal and copy', async () => {
    const body = await render(Organisation, '/access/organisation', { tokenFails: true })

    expect(body).not.toContain('regenerate')
    expect(body).not.toContain('reveal')
    expect(body).not.toContain('copy')
  })

  // ...all three of which are genuinely offered when the token does arrive, so
  // the assertions above are about the failed branch rather than about controls
  // this page never had.
  it('offers all three once the token arrives', async () => {
    const body = await organisation()

    expect(body).toContain('regenerate')
    expect(body).toContain('reveal')
    expect(body).toContain('copy')
  })
})

// What the enrolment token is decides what "hidden" can mean here. GET
// /organisation/agent-token answers it to any authenticated member
// (pkg/handlers/authorisation_test.go lists it under readRoutes) and every agent
// in the fleet holds the same string, so this is a re-readable org credential
// rather than a secret shown once. The reveal toggle is protection against a
// shoulder or a screen share, and these tests pin exactly that much: the glyphs
// are masked, and the value is not smuggled into anywhere that outlives the
// field. Claiming more than that would be a promise the endpoint does not make.
describe('the agent token in the document', () => {
  const TOKEN = 'tok_abcdef0123456789'

  it('is masked until it is revealed', async () => {
    const markup = await markupOf(Organisation, '/access/organisation')

    // Anchored on the value rather than on the id: what has to be true is that
    // the element *carrying the token* is the masked one, and asserting on the
    // id would still pass if a second, unmasked copy were added beside it.
    expect(markup).toMatch(/<input type="password"[^>]*value="tok_abcdef0123456789"/)
  })

  // The attribute sweep, and the reason it is written as one: a token copied
  // into a `title`, an `aria-label` or a `data-` attribute survives the mask,
  // is read out by a screen reader, and shows up in a screenshot of the tooltip.
  // Each is a plausible next edit - a "click to copy" hint on the field is the
  // obvious one - so this fails on the edit rather than on the incident.
  it('is in no attribute other than the field it belongs to', async () => {
    const markup = await markupOf(Organisation, '/access/organisation')
    const leaks = [...markup.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].filter(
      ([, name, content]) => content.includes(TOKEN) && name !== 'value',
    )

    expect(leaks.map(([, name]) => name)).toEqual([])
  })

  // And it is nowhere on the page that does not carry it, which is the other
  // half of "which page owns the credential".
  it('does not reach the users page at all', async () => {
    expect(await markupOf(Users, '/access/users')).not.toContain(TOKEN)
  })
})

// index.css lowercases the console's own chrome and deliberately not its data,
// and it names this exact case as the reason: "Levi van Noort" became "levi van
// noort". This is the page where that lands next to the control that revokes
// somebody's access, so the escape hatch has to be on the value itself - which
// is an attribute assertion, because the stripped text reads the same either
// way.
describe('a member name and address', () => {
  const withColleague = () => markupOf(Users, '/access/users', { members: [...MEMBERS, COLLEAGUE] })

  it('renders with the casing the controlplane gave it', async () => {
    const body = await render(Users, '/access/users', { members: [...MEMBERS, COLLEAGUE] })

    expect(body).toContain('Levi van Noort')
    expect(body).toContain('Levi.van.Noort@Example.COM')
  })

  it('carries data-verbatim so the stylesheet cannot re-case it', async () => {
    const markup = await withColleague()

    expect(markup).toMatch(/data-verbatim[^>]*>Levi van Noort</)
    expect(markup).toMatch(/data-verbatim[^>]*>Levi\.van\.Noort@Example\.COM</)
  })

  // The role badge is the other half: `[data-slot='badge']` is a lowercasing
  // selector, and Role is this console's narrowing of a field the wire types as
  // a bare string - so a controlplane answering `Owner` would be re-cased into
  // a different word for the thing that decides who can remove whom.
  it('marks the role badge verbatim too', async () => {
    const markup = await withColleague()

    expect(markup).toMatch(
      /data-slot="badge"[^>]*data-verbatim|data-verbatim[^>]*data-slot="badge"/,
    )
  })
})

// The gap this page shipped with: 517 lines, no empty state anywhere, and a
// members list branching on v5's `isLoading` rather than `isPending`. A fresh
// organisation and an unreachable controlplane both fell through to one line -
// so an owner whose request failed was told their organisation has no members.
describe('the members list', () => {
  it('offers the first-run panel when the organisation is genuinely empty', async () => {
    const body = await render(Users, '/access/users', { members: [] })

    expect(body).toContain('no members yet')
    expect(body).not.toContain('members could not be loaded')
  })

  it('names the controlplane when the read failed', async () => {
    const body = await render(Users, '/access/users', { membersFail: true })

    expect(body).toContain('members could not be loaded')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).not.toContain('no members yet')
  })

  // The assertion that matters is that the two are distinguishable, not that a
  // string is absent: a component that throws renders as nothing and would
  // satisfy both `not.toContain`s above.
  it('reads differently in the two states', async () => {
    const empty = await render(Users, '/access/users', { members: [] })
    const failed = await render(Users, '/access/users', { membersFail: true })

    expect(empty).not.toBe(failed)
    expect(failed.includes('no members yet') && failed.includes('could not be loaded')).toBe(false)
  })

  // A headcount is a claim, and neither of the two states above is entitled to
  // make one. "0 people in your organisation" over a failed read is the same
  // lie as the first-run panel, said with a number.
  it('claims no headcount in either state', async () => {
    for (const body of [
      await render(Users, '/access/users', { members: [] }),
      await render(Users, '/access/users', { membersFail: true }),
    ]) {
      expect(body).not.toContain('0 people in your organisation')
    }
  })
})

// The invitations card used to vanish whenever the list was empty, so "we have
// not asked yet", "you have issued none" and "the request failed" were one blank
// space - and an operator who had just created a link read the absence as the
// link having been accepted.
describe('the invitations list', () => {
  it('says there are none rather than disappearing', async () => {
    const body = await users()

    expect(body).toContain('invitations')
    expect(body).toContain('no invitations outstanding')
  })

  it('names the controlplane when the read failed', async () => {
    const body = await render(Users, '/access/users', { invitationsFail: true })

    expect(body).toContain('invitations could not be loaded')
    expect(body).not.toContain('no invitations outstanding')
  })
})

// A lapsed invitation keeps `status = 'pending'` in the database until something
// touches the row, because the controlplane stamps `expired` lazily. The list
// therefore has to read the clock as well as the status - and the row that has
// rotted must not offer the link, because copying it is handing somebody a
// credential that will be refused after they have been told it works.
describe('an invitation that has lapsed', () => {
  const lapsed = () =>
    render(Users, '/access/users', {
      invitations: [
        invitation({ status: 'pending', expires_at: new Date(Date.now() - WEEK).toISOString() }),
      ],
    })
  const live = () => render(Users, '/access/users', { invitations: [invitation()] })

  it('does not read as pending', async () => {
    const body = await lapsed()

    expect(body).toContain('expired')
    expect(body).not.toContain('pending')
  })

  it('withholds the link a live invitation offers', async () => {
    expect(await lapsed()).not.toContain('copy link')
    expect(await live()).toContain('copy link')
  })

  // Still revocable, so the row is not something an operator can only stare at.
  it('can still be revoked', async () => {
    expect(await lapsed()).toContain('revoke')
  })

  it('reads differently from a live one', async () => {
    const body = await live()

    expect(body).toContain('pending')
    expect(body).not.toContain('expired')
  })
})

// The status field is a bare string on the wire, so a controlplane one version
// ahead can answer a word this console has never seen. The one reading it must
// never fall back to is "pending": that claims a link still works, which is the
// thing nobody can check until it fails.
describe('an invitation whose status this console does not know', () => {
  it('shows the word it was given rather than guessing pending', async () => {
    const body = await render(Users, '/access/users', {
      invitations: [invitation({ status: 'superseded' })],
    })

    expect(body).toContain('superseded')
    expect(body).not.toContain('pending')
    expect(body).not.toContain('copy link')
  })
})

// The fifth state, and the one a settings page is most likely to skip because
// the card chrome is already on screen. Both of these surfaces had none: the
// members list branched on v5's `isLoading`, and the token field rendered
// itself empty while the request was still out - which is the same box it shows
// for an organisation with no token, sending an operator to regenerate one and
// breaking every agent holding the real one.
describe('the first load', () => {
  it('announces the members list once rather than per placeholder', async () => {
    const markup = await markupOf(Users, '/access/users', { pending: true })

    expect(markup).toContain('aria-busy="true"')
    expect((markup.match(/role="status"/g) ?? []).length).toBe(1)
    expect(markup).toContain('loading members')
  })

  // Not the empty reading and not the error reading, which is the distinction
  // that was collapsed: a skeleton says "we are asking", and the other two say
  // things about the organisation that nobody has been told yet.
  it('is neither the empty nor the failed reading', async () => {
    const body = await render(Users, '/access/users', { pending: true })

    expect(body).not.toContain('no members yet')
    expect(body).not.toContain('could not be loaded')
    expect(body).not.toContain('person in your organisation')
  })

  it('does not offer the token field before the token has arrived', async () => {
    const markup = await markupOf(Organisation, '/access/organisation', { pending: true })

    expect(markup).toContain('loading the agent token')
    expect(markup).not.toContain('id="agent_token"')
    // The controls that act on a token nobody has yet, in particular the one
    // that would replace it.
    expect(markup).not.toContain('regenerate')
  })
})

// The token is re-readable, which is not the same as harmless, so the loaded
// field says what holding it allows. That sentence belongs to the loaded branch
// only: the failed and pending readings must not talk about a token nobody has
// seen. The failed one gets a retry in place of "reload".
describe('the agent token guidance', () => {
  it('warns what the token allows once it has arrived', async () => {
    const body = await organisation()

    expect(body).toContain('anyone holding this token can enrol a host')
    expect(body).toContain('regenerate it if it leaks')
  })

  it('offers a retry, and no guidance, when the token could not be read', async () => {
    const body = await render(Organisation, '/access/organisation', { tokenFails: true })

    expect(body).toContain('try again')
    expect(body).not.toContain('anyone holding this token')
  })
})

// PageHeader owns the h1, so every card on the page is an h2 - the same outline
// /account and /settings have. h3 straight under the h1 left a level missing.
describe('the access page outline', () => {
  it('heads each section at h2', async () => {
    const markup = await markupOf(Organisation, '/access/organisation')

    expect(markup).not.toContain('<h3')
    for (const title of ['invite', 'members', 'invitations', 'agent enrolment token']) {
      expect(markup).toMatch(new RegExp(`<h2[^>]*>${title}</h2>`))
    }
  })
})
