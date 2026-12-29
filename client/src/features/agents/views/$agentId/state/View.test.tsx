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

import type { DesiredState } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { agentKeys } from '@/features/agents/queries'
import { View as StateTab } from './View'

// The state tab is the product's core output: what one machine is told to hold,
// and what actually happened when it tried. Four different facts leave this page
// with no resources on it, they send an operator to four different places, and
// for a long time three of them rendered the same friendly sentence.
//
//   - the request failed. Nothing is known, and the operator is sent to the
//     controlplane.
//   - nothing is declared. The request succeeded and the answer is empty, so the
//     operator is sent to their config repo.
//   - the agent has never converged. A full desired state with no outcomes
//     beside it, and nothing wrong with either.
//   - the agent converges kinds this console cannot lay out. The machine holds
//     more than the page can show, and the console is what is behind.
//
// Sibling file orphans.test.tsx covers the leftovers half of this tab. This one
// is about the four readings never being mistaken for each other.

const AGENT_ID = 'a-1'

// React Query optimistically resets a failed query to pending the moment an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off the seeded failure below renders as the loading skeleton and the error
// assertions pass against three grey bars. The same trap
// features/list-failure.test.tsx documents.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// The tab's markup, untouched. Most assertions read the tag-stripped body from
// mount() below; the accessibility ones need the attributes.
async function raw(seed: (client: QueryClient) => Promise<void> | void): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  await seed(client)

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: 'state', component: StateTab }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/state`] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A render that threw lands in the router's boundary as an empty string, and
  // an empty string satisfies every `not.toContain` below without a page having
  // been drawn at all.
  expect(markup.length).toBeGreaterThan(400)
  return markup
}

async function mount(seed: (client: QueryClient) => Promise<void> | void): Promise<string> {
  const markup = await raw(seed)
  return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

const loaded = (state: Partial<DesiredState>) =>
  mount((client) => {
    client.setQueryData(agentKeys.state(AGENT_ID), state)
  })

const failed = () =>
  mount((client) =>
    client.prefetchQuery({
      queryKey: agentKeys.state(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    }),
  )

const ONE_FILE: Partial<DesiredState> = {
  files: [{ name: 'motd', path: '/etc/motd', content: 'hello\n' }],
}

describe('the four readings of a state tab with nothing on it', () => {
  it('sends a failed request to the controlplane, not to the config repo', async () => {
    const body = await failed()

    expect(body).toContain('could not load the desired state')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).not.toContain('nothing is declared for this machine')
    expect(body).not.toContain('config repo matches this agent')
  })

  // The state read does not poll, so the card has to offer the retry itself
  // rather than point at an unlabelled icon in the header.
  it('offers a retry in place on a failed request', async () => {
    const body = await failed()

    expect(body).toContain('try again')
    expect(body).not.toContain('refresh from the header')
  })

  it('sends a genuinely empty state to the config repo, not to the controlplane', async () => {
    const body = await loaded({})

    expect(body).toContain('nothing is declared for this machine')
    expect(body).toContain('no profile in your config repo matches this agent')
    expect(body).not.toContain('could not load')
  })

  // Neither of the above: the state is there, and the outcome column beside
  // every row is empty because the host has not run yet. Twenty blank cells are
  // not an answer, so the reason is stated once in words.
  it('says a host has not converged rather than leaving the outcomes blank', async () => {
    const body = await loaded(ONE_FILE)

    expect(body).toContain('not converged yet')
    expect(body).toContain('has not reported a converge')
    expect(body).not.toContain('nothing is declared for this machine')
    expect(body).not.toContain('could not load')
  })

  // The console's own age, not the operator's missing config. A host whose only
  // declared kind is one this bundle cannot lay out read as a host with nothing
  // declared at all, which sends an operator to a config repo that is correct.
  it('blames itself, not the config repo, for a kind it cannot read', async () => {
    const body = await mount((client) => {
      client.setQueryData(
        agentKeys.state(AGENT_ID),
        JSON.parse('{"zfs_datasets": [{"name": "tank/data"}]}'),
      )
    })

    expect(body).toContain('kinds this console cannot read')
    expect(body).toContain('zfs_datasets')
    expect(body).toContain('1 declared')
    expect(body).not.toContain('nothing is declared for this machine')
  })

  // The point of the three assertions above stated directly: not that a string
  // is absent from each, but that no two of these pages are the same page. A
  // component that throws renders as '' and would satisfy every not.toContain.
  it('renders four different pages', async () => {
    const pages = [
      await failed(),
      await loaded({}),
      await loaded(ONE_FILE),
      await loaded({ files: [], sources: {}, outcomes: {} } as Partial<DesiredState>),
    ]

    expect(new Set(pages.slice(0, 3)).size).toBe(3)
    // An empty state is an empty state however the controlplane spells it: all
    // arrays present and empty reads the same as an absent document.
    expect(pages[3]).toBe(pages[1])
  })
})

describe('the loading state', () => {
  // Nothing seeded, so the query is pending on the first render - the state
  // `isLoading` got wrong. `isLoading` is `isPending && isFetching` in v5, so a
  // first load with no request in flight (offline, or waiting out a backoff)
  // read as loaded and fell all the way through to the empty branch.
  it('is neither of the two answers about the data', async () => {
    const body = await mount(() => {})

    expect(body).toContain('loading the desired state')
    expect(body).not.toContain('nothing is declared for this machine')
    expect(body).not.toContain('could not load the desired state')
  })

  it('carries aria-busy and hides every skeleton behind one announcement', async () => {
    const markup = await raw(() => {})

    expect(markup).toContain('aria-busy="true"')
    // One role="status" for the surface, not one per grey bar (§2).
    expect(markup.match(/role="status"/g)).toHaveLength(1)
    // The placeholders themselves are decoration. Grey bars announced as rows
    // is the empty state, said with more confidence than the page has.
    const skeletons = markup.match(/data-slot="skeleton"/g)?.length ?? 0
    expect(skeletons).toBeGreaterThan(1)
    expect(markup.match(/data-slot="skeleton" aria-hidden/g)?.length ?? 0).toBe(skeletons)
  })
})

// A converge outcome the console cannot read must not read as a healthy one.
// `ResourceOutcome` is hand-narrowed over a Go `map[string]string`, so the type
// is a promise about the controlplane this bundle was built against.
describe('an outcome this console has never heard of', () => {
  it('shows the agent word rather than a verdict we invented', async () => {
    const body = await loaded({
      ...ONE_FILE,
      converged_at: '2026-08-20T08:00:00Z',
      outcomes: { 'file.motd': 'quarantined' as never },
    })

    expect(body).toContain('quarantined')
    // The two readings it must not fall through to: the healthy steady state,
    // and a change it never made.
    expect(body).not.toContain('managed')
    expect(body).not.toContain('applied')
  })

  it('does not take the tab down with it', async () => {
    // Rendering at all is the assertion: indexing the outcome map and
    // destructuring the result threw a TypeError on a fifth value, and inside
    // the router's boundary that is a blank state tab rather than a broken
    // badge. mount() already refuses a markup shorter than a page.
    const body = await loaded({
      files: [{ name: 'motd', path: '/etc/motd', content: 'hello\n' }],
      packages: [{ name: 'nginx', ensure: 'present' }],
      converged_at: '2026-08-20T08:00:00Z',
      outcomes: { 'file.motd': 'quarantined' as never, 'package.nginx': 'failed' },
    })

    expect(body).toContain('motd')
    expect(body).toContain('nginx')
    expect(body).toContain('failed')
    expect(body).toContain('1 not recognised')
  })
})

// pkg/types/resource.go: `skipped` is reserved for a resource blocked by a
// failed requisite, and a satisfied guard is an unchanged no-op. "skipped" on
// screen reads as a decision somebody took; what it means is that the resource
// never ran and the host holds whatever it held before.
describe('a resource blocked by a failed requisite', () => {
  it('reads as not run rather than as skipped', async () => {
    const body = await loaded({
      packages: [{ name: 'nginx', ensure: 'present' }],
      services: [{ name: 'nginx', ensure: 'running', require: ['package.nginx'] }],
      converged_at: '2026-08-20T08:00:00Z',
      outcomes: { 'package.nginx': 'failed', 'service.nginx': 'skipped' },
    })

    expect(body).toContain('not run')
    expect(body).toContain('failed')
    expect(body).not.toContain('skipped')
    // The edge that caused it, on the row that declared it.
    expect(body).toContain('requires package.nginx')
  })
})

// An origin this console has no icon for used to fall through to the manual
// pill - the one origin meaning "no config repo is responsible for this" - so an
// operator tracing a resource was sent to look for a hand-typed apply that never
// happened.
//
// The "inherited from" overview had the same bug one layer up, with a different
// shape: an unrecognised origin fell into the profile branch and was filed under
// a profile named by a `?? 'profile'` fallback, so the summary of what composed
// this machine's state named a profile that does not exist in the repo.
describe('a provenance layer this console has never heard of', () => {
  it('shows the origin the controlplane sent', async () => {
    const body = await loaded({
      ...ONE_FILE,
      sources: { 'file.motd': { origin: 'fleet-policy' } },
    })

    expect(body).toContain('fleet-policy')
    expect(body).toContain('layer this console cannot name')
    // Not filed under a phantom profile, and not attributed to the one origin
    // that means no config repo is responsible for the resource.
    expect(body).not.toContain('inherited from profile ')
  })

  it('still reads a profile and a manual apply the way it always did', async () => {
    const body = await loaded({
      files: [
        { name: 'motd', path: '/etc/motd', content: '' },
        { name: 'issue', path: '/etc/issue', content: '' },
      ],
      sources: {
        'file.motd': { origin: 'profile', profile_name: 'base' },
        'file.issue': { origin: 'manual' },
      },
    })

    expect(body).toContain('base')
    expect(body).toContain('manual')
    expect(body).not.toContain('layer this console cannot name')
  })
})
