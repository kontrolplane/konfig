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

import type { Reactor } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'

import { reactorKeys, reactorsQuery } from './queries'
import { View as List } from './views/View'
import { View as Detail } from './views/Detail'

// A reactor is the only object in konfig that acts on a fleet with nobody
// watching: an event matches, and the controlplane converges a host, runs a
// function on it, or posts its json somewhere, unattended. So the promise these
// two pages have to keep is narrower than "it renders": what they say a reactor
// will do has to be either true or an admission that they do not know.
//
// The three readings that matter, and each is a bug this file is holding shut:
//
//   - an action from a newer controlplane must not read as converge. The wire
//     carries `action` as a bare string (types.Reactor.Action), so this build
//     can be handed a word it has never seen, and every surface that words the
//     effect used to reach it through `=== 'webhook'`, then `=== 'run'`, then
//     "otherwise converge".
//   - a reactor that can never fire must look different from one that can. It
//     parses, it validates, it syncs, and nothing anywhere reports that it
//     matched nothing, so the console is the only place it is visible at all.
//   - "we could not ask" must look like neither of the above, on both pages.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, so without retryOnMount off every seeded error below renders
// as a skeleton and every error assertion passes against three grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const reactor = (over: Partial<Reactor>): Reactor =>
  ({
    id: 'r-1',
    name: 'restart-web',
    category: 'beacon',
    event: 'service_down',
    action: 'converge',
    created_at: '2026-08-01T10:00:00Z',
    updated_at: '2026-08-26T08:00:00Z',
    ...over,
  }) as Reactor

// A rule that works: an event konfig really emits, an action this build knows.
const live = reactor({})

// The disk_low bug the example config repo shipped: the beacon emits disk_high,
// so this pattern matches nothing, forever, silently.
const dead = reactor({ id: 'r-2', name: 'disk-guard', event: 'disk_low' })

// An action declared against a controlplane newer than this console. Not
// invalid - the controlplane may well know exactly what to do with it - which
// is why the honest reading is "this console cannot say" rather than an error.
const future = reactor({ id: 'r-3', name: 'isolate-host', action: 'quarantine' })

const webhook = reactor({
  id: 'r-4',
  name: 'page-oncall',
  action: 'webhook',
  webhook_url: 'https://hooks.example.com/services/T00000/B00000/XXXXXXXXXXXXXXXX',
})

// Every route either page resolves a `<Link to>` against. The router throws on
// an unknown one, and a throw inside the boundary renders as the empty string -
// which would quietly satisfy every not.toContain below.
const DESTINATIONS = ['/automation', '/events', '/documentation', '/reactors/$reactorId'] as const

type Mode = 'loaded' | 'empty' | 'failed' | 'loading' | 'paused' | 'gone'

async function client(mode: Mode, reactors: Reactor[]): Promise<QueryClient> {
  const queryClient = new QueryClient({
    // `enabled: false` reproduces a first load that is not in flight without a
    // network stack: status stays 'pending' and fetchStatus stays 'idle', which
    // is the shape React Query gives an offline browser or a retry inside its
    // backoff. It is the one state where v5's isLoading and isPending disagree.
    defaultOptions: {
      queries: { ...RETRYLESS, ...(mode === 'paused' && { enabled: false }) },
    },
  })

  if (mode === 'failed') {
    await queryClient.prefetchQuery({
      ...reactorsQuery(),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (mode !== 'loading' && mode !== 'paused') {
    // 'gone' is the controlplane answering, with a list this reactor is not in -
    // which is what a reactor removed from the git source looks like.
    queryClient.setQueryData(reactorKeys.all, mode === 'empty' || mode === 'gone' ? [] : reactors)
  }

  return queryClient
}

function mount(
  queryClient: QueryClient,
  path: string,
  entry: string,
  component: FunctionComponent,
) {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const routes = DESTINATIONS.filter((destination) => destination !== path).map((destination) =>
    createRoute({ getParentRoute: () => appRoute, path: destination }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({ getParentRoute: () => appRoute, path, component }),
        ...routes,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  })

  return { router, queryClient }
}

async function markup(
  mode: Mode,
  page: 'list' | 'detail',
  reactors: Reactor[] = [live],
): Promise<string> {
  const path = page === 'list' ? '/automation' : '/reactors/$reactorId'
  // The detail page is entered on the first fixture's own id, so a test can hand
  // it whichever reactor it is about rather than having to renumber the fixture.
  const entry = page === 'list' ? path : `/reactors/${reactors[0].id}`
  const mounted = mount(await client(mode, reactors), path, entry, page === 'list' ? List : Detail)
  await mounted.router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={mounted.queryClient}>
      <TooltipProvider>
        <RouterProvider router={mounted.router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A component that throws is caught by the router's boundary and renders as
  // the empty string, which satisfies every not.toContain in this file without
  // rendering a page at all.
  expect(html.length).toBeGreaterThan(400)

  return html
}

// The readable text, so an assertion is about what an operator sees rather than
// about an attribute. `raw` markup is kept for the two assertions that are
// genuinely about classes (the skeleton's grid shape) and attributes.
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const read = async (mode: Mode, page: 'list' | 'detail', reactors?: Reactor[]) =>
  text(await markup(mode, page, reactors))

describe('the reactor list', () => {
  it('shows a reactor and what it does', async () => {
    const body = await read('loaded', 'list')

    expect(body).toContain('restart-web')
    expect(body).toContain('beacon')
    expect(body).toContain('service_down')
    expect(body).toContain("the event's agent")
  })

  // The four states, and the two pairs that are the whole §1 contract: a failed
  // fetch sends an operator to the controlplane, an empty list sends them to
  // their konfig.hcl, and swapping those two is the worst outcome on the page.
  // features/list-failure.test.tsx pins the copy; what is pinned here is that a
  // first load which has not *started* is neither of them.
  it('reads a paused first load as loading, not as an empty rule set', async () => {
    const body = await read('paused', 'list')

    expect(body).toContain('loading reactors')
    expect(body).not.toContain('no reactors yet')
    expect(body).not.toContain('could not be loaded')
  })

  it('renders four distinguishable states', async () => {
    const bodies = {
      loading: await read('loading', 'list'),
      failed: await read('failed', 'list'),
      empty: await read('empty', 'list'),
      loaded: await read('loaded', 'list'),
    }

    const seen = Object.entries(bodies)
    for (const [name, body] of seen)
      for (const [other, otherBody] of seen) if (name !== other) expect(body).not.toBe(otherBody)
  })

  // The row for an action this build has never heard of. "the event's agent" is
  // converge's wording for re-applying desired state to a host, and it is what
  // the old `action === 'webhook' ? … : …` ternary printed for every action it
  // did not recognise.
  it('never words an unrecognised action as converge', async () => {
    const body = await read('loaded', 'list', [future])

    expect(body).toContain('quarantine')
    expect(body).toContain('this console cannot say')
    // Converge's two wordings, neither of which this row is entitled to.
    expect(body).not.toContain("the event's agent")
    expect(body).not.toContain('no agent to act on')
    // The word itself survives in exactly one place - the hint listing the
    // actions the console *does* know, which is the opposite of claiming this is
    // one of them - so it is removed before asserting it appears nowhere else.
    expect(body.replace('converge, run, webhook', '')).not.toContain('converge')
  })

  // The action string reaches the badge, which index.css lowercases as chrome,
  // so it needs data-verbatim - an action declared as `Quarantine` has to arrive
  // spelled the way the repo spelled it, or the console is misreporting the
  // config it is displaying.
  it('keeps the action string verbatim in its badge', async () => {
    const html = await markup('loaded', 'list', [reactor({ action: 'Quarantine' })])

    expect(html).toContain('data-verbatim')
    expect(text(html)).toContain('Quarantine')
  })

  // A reactor that can never fire against one that can, in the same list. The
  // dead one is invisible everywhere else in konfig: it parses, it validates, it
  // syncs, and no failure is ever reported for an event that never arrives.
  it('marks a reactor that can never fire, and leaves a working one unmarked', async () => {
    const both = await read('loaded', 'list', [live, dead])
    const onlyLive = await read('loaded', 'list', [live])

    expect(both).toContain('never fires')
    expect(both).toContain('disk_high')
    expect(onlyLive).not.toContain('never fires')
  })

  // And that the mark is not what "we have not asked yet" looks like: §1's 0 and
  // — are different facts, and so are "this rule is broken" and "no answer".
  it('marks nothing while the list is still on its way', async () => {
    const body = await read('loading', 'list')

    expect(body).not.toContain('never fires')
    expect(body).not.toContain('no reactors yet')
  })
})

describe('the reactor detail page', () => {
  it('says in words what the reactor will do', async () => {
    const body = await read('loaded', 'detail')

    expect(body).toContain('restart-web')
    expect(body).toContain('when the fleet emits')
    expect(body).toContain('re-applying its desired state')
  })

  // The sentence, the chain's accessible label, and the action card all wording
  // an unrecognised action honestly. This is the assertion the whole feature
  // turns on: "converge" on this page is a claim that the controlplane will
  // re-apply desired state across a fleet with nobody watching.
  it('never describes an unrecognised action as converge', async () => {
    const body = await read('loaded', 'detail', [future])

    expect(body).toContain('does not recognise')
    expect(body).toContain('quarantine')
    expect(body).not.toContain('re-applying its desired state')
    expect(body).not.toContain("the event's agent")
    // As in the list: "converge" is allowed only inside the sentence naming the
    // actions the console knows, never as a description of this one.
    expect(body.replaceAll('converge, run, webhook', '')).not.toContain('converge')
  })

  // The diagram's only text path. Without a label the chain announces as
  // "list, 3 items" - the arrows are aria-hidden and each stage is a bare chip -
  // so the one element carrying what this reactor does said nothing at all.
  it('names the flow diagram after what this reactor does', async () => {
    const html = await markup('loaded', 'detail')

    expect(html).toContain('aria-label="on beacon.service_down, restart-web converges')
  })

  // A webhook url is the widest value this page holds, so it has to be allowed
  // to break rather than widen the card past the grid track it sits in.
  //
  // `break-words`, not the `break-all` this used to pin: a url is structured, so
  // it breaks at pieces an operator can still read, and `break-all` floors the
  // value's min-content at one character - which is what let it starve the label
  // beside it until "webhook url" rendered as "webh / ook / url" (proved in a
  // WebKit render; see views/Detail.tsx). The card it must not widen is held by
  // the Field grid's value track, not by word-break.
  it('lets a long webhook url break rather than widen the card', async () => {
    const html = await markup('loaded', 'detail', [webhook])

    expect(text(html)).toContain('hooks.example.com')
    expect(html).toContain('break-words')
    expect(html).not.toContain('break-all')
  })

  // The three dead ends, and the reason each has to be its own reading: "not
  // found" tells an operator to go and look at their git source, which is a lie
  // when the truth is that the controlplane did not answer - and the loading
  // page is neither, because flashing either one for a paint teaches an operator
  // to distrust both.
  it('says the fetch failed, and does not blame the git source', async () => {
    const body = await read('failed', 'detail')

    expect(body).toContain('could not load this reactor')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).not.toContain('reactor not found')
    expect(body).not.toContain('git source')
  })

  // The git-source hint is DetailNotFound's default and it is right here: a
  // reactor exists only because a konfig.hcl declares one, and nothing in the
  // console or over the api can create or delete one.
  it('blames the git source when the controlplane answered and the reactor is gone', async () => {
    const body = await read('gone', 'detail')

    expect(body).toContain('reactor not found')
    expect(body).toContain('removed from the git source')
    expect(body).not.toContain('could not load this reactor')
  })

  it('reads a paused first load as loading, not as a removed reactor', async () => {
    const body = await read('paused', 'detail')

    expect(body).toContain('loading reactor')
    expect(body).not.toContain('reactor not found')
    expect(body).not.toContain('could not load this reactor')
  })

  // The chrome has to survive the wait. A page that swaps its whole self for a
  // skeleton takes the back link with it, and an operator watching a slow
  // controlplane then has no way out but the browser's back button.
  it('keeps the way out of the page in every state that is not the reactor', async () => {
    expect(await read('loading', 'detail')).toContain('reactors')
    expect(await read('failed', 'detail')).toContain('back to reactors')
    expect(await read('gone', 'detail')).toContain('back to reactors')
  })

  it('renders four distinguishable states', async () => {
    const bodies = {
      loading: await read('loading', 'detail'),
      failed: await read('failed', 'detail'),
      gone: await read('gone', 'detail'),
      loaded: await read('loaded', 'detail'),
    }

    const seen = Object.entries(bodies)
    for (const [name, body] of seen)
      for (const [other, otherBody] of seen) if (name !== other) expect(body).not.toBe(otherBody)
  })

  // The skeleton and the body it stands in for, as grid shapes. This page's body
  // is a DetailGrid of equal tiles (md:grid-cols-2 xl:grid-cols-3), and
  // DetailSkeleton's default is the two-column DetailColumns split - so before
  // `layout="grid"` the page redrew from a wide column beside a narrow aside
  // into three tiles on the frame its data landed. A layout jump on a page
  // somebody is clicking through is a click that lands on the wrong thing.
  it('loads into the same grid its body uses', async () => {
    const loading = await markup('loading', 'detail')
    const loaded = await markup('loaded', 'detail')

    expect(loading).toContain('xl:grid-cols-3')
    expect(loaded).toContain('xl:grid-cols-3')
    // The columns layout's own grid lines, which must not appear on either.
    expect(loading).not.toContain('2fr')
    expect(loaded).not.toContain('2fr')
  })
})
