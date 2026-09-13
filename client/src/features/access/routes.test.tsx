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

// Both list queries keep the Page envelope: the headcount is the organisation's
// total, not the length of the one page we fetched.
const page = <T,>(items: T[], total = items.length) => ({ items, total, page: 1, limit: 100 })

async function render(
  component: FunctionComponent,
  path: string,
  { tokenFails = false, memberTotal = MEMBERS.length } = {},
): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  client.setQueryData(userKeys.current, OWNER)
  client.setQueryData(organisationKeys.members, page(MEMBERS, memberTotal))
  client.setQueryData(invitationKeys.all, page([]))

  if (tokenFails) {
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

// The list is one page at a fixed limit, and the number beside "members" used to
// be that page's length - so an organisation of 250 people was announced as
// "100 people in your organisation" and the search box quietly filtered a slice.
describe('the headcount', () => {
  it('counts the organisation rather than the page, and says when it is showing one', async () => {
    const body = await render(Users, '/access/users', { memberTotal: 250 })

    expect(body).toContain('250 people in your organisation')
    expect(body).toContain('showing the first 1')
  })

  it('says nothing about truncation when the page is the whole organisation', async () => {
    expect(await users()).not.toContain('showing the first')
  })
})

// The token is readable by every member of the organisation (the GET has no
// manager check) and anyone holding it can enrol a host. Neither fact was on the
// page, which left a fleet-wide credential looking like a config value.
describe('what the agent token section says about the token', () => {
  it('states the blast radius and who can read it', async () => {
    const body = await organisation()

    expect(body).toContain('anyone holding it can enrol a host here')
    expect(body).toContain('every member of the organisation can read it')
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
