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

import type { Module, Profile } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { agentKeys } from '@/features/agents/queries'
import { moduleKeys } from '@/features/modules/queries'
import { profileKeys } from '@/features/profiles/queries'
import { View } from './views/Detail'

// The profile detail page reads three queries and carries thirteen "nothing
// here" panels, which is more than any other page in the console - so the risk
// on it was never a missing state, it was several wrong ones. Two were:
//
//   - the page-level failure rendered a DetailPage wrapping a DetailEmpty, so an
//     unreachable controlplane produced a page whose body was the same quiet
//     grey card as "this profile declares nothing". A failed fetch that does not
//     read as a failure sends an operator into a git repo that is fine, while
//     the broken thing says nothing at all.
//   - the "applies to" panel collapsed pending and failed into one card, and
//     the fleet failing there was one branch away from "no agent matches this
//     selector" - a claim about the operator's konfig.hcl made on the evidence
//     of a request that never landed.
//
// Both are the list pages' error-is-not-empty contract
// (features/list-failure.test.tsx) applied to a detail page and to its
// individual panels, and each of them left the console pointing at the wrong
// thing to go and fix.

// Without this a seeded failure renders as the loading skeleton: React Query
// optimistically resets a failed query to pending when an observer mounts,
// because it intends to retry it.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const PROFILE_ID = 'p-1'

const profile: Profile = {
  id: PROFILE_ID,
  name: 'Web-Tier.EU',
  selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
  document: 'file "motd" {\n  content = "hello"\n}\n',
  document_path: 'konfig.hcl',
  includes: [{ module: 'firewall', args: { tcp_ports: '443', banner: '' } }],
  priority: 20,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
} as Profile

const firewall: Module = {
  id: 'm-1',
  name: 'firewall',
  document: '',
  parameters: [{ name: 'tcp_ports' }, { name: 'banner', default: '' }],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as Module

// What the profiles read answered. `failed` is a real rejection rather than a
// hand-built error state, so the cache lands exactly where an unreachable
// controlplane leaves it; `gone` is the controlplane answering with a list this
// profile is not in, which is how a profile deleted from the repo arrives.
//
// `paused` is the first load that is not in flight: React Query holds a query at
// status 'pending' with fetchStatus 'idle' whenever it will not run it yet - an
// offline browser, a retry waiting out its backoff. It is here because it is the
// one state where v5's `isLoading` and `isPending` disagree, and a page
// branching on the former falls past its skeleton into "not found".
type Page = 'loaded' | 'failed' | 'gone' | 'loading' | 'paused'

// And what the fleet read answered, which the page has to report separately: a
// profile is perfectly readable while the fleet is unreachable.
type Fleet = 'loaded' | 'empty' | 'failed' | 'loading'

// ConvergeNowButton reads the signed-in account, and AuthProvider takes it from
// a cookie at construction. There is no DOM here, so the smallest document that
// satisfies that read stands in: no cookie, so no account, so the button renders
// in its least privileged form.
function withDocument<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had)
    Object.defineProperty(globalThis, 'document', { value: { cookie: '' }, configurable: true })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

// Every destination the page can link to. The router resolves each `to` at
// render and an unknown one throws into the error boundary - which renders an
// empty string and would quietly satisfy every `not.toContain` below.
const DESTINATIONS = [
  '/profiles',
  '/modules',
  '/modules/$moduleId',
  '/agents/$agentId',
  '/values',
  '/source',
  '/documentation',
] as const

async function render(
  page: Page,
  options: { fleet?: Fleet; modules?: 'loaded' | 'failed' | 'loading' } = {},
): Promise<string> {
  const fleet = options.fleet ?? 'empty'
  const modules = options.modules ?? 'loaded'

  const client = new QueryClient({
    // `enabled: false` reproduces a first load that is not in flight without a
    // network stack: status stays 'pending' and fetchStatus stays 'idle', which
    // is the shape React Query gives an offline browser. Seeded queries are
    // unaffected - setQueryData resolves them whether or not they may fetch.
    defaultOptions: { queries: { ...RETRYLESS, ...(page === 'paused' && { enabled: false }) } },
  })

  if (page === 'failed') {
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (page === 'gone') {
    client.setQueryData(profileKeys.all, [])
  } else if (page === 'loaded') {
    client.setQueryData(profileKeys.all, [profile])
  }

  if (modules === 'failed') {
    await client.prefetchQuery({
      queryKey: moduleKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (modules === 'loaded') {
    client.setQueryData(moduleKeys.all, [firewall])
  }

  if (fleet === 'failed') {
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (fleet === 'empty') {
    client.setQueryData(agentKeys.all, [])
  } else if (fleet === 'loaded') {
    client.setQueryData(agentKeys.all, [
      { id: 'a-1', name: 'web-01.EU', status: 'online', facts: { role: 'web' } },
    ])
  }

  const rootRoute = createRootRoute()
  const detailPath = '/profiles/$profileId'
  const routes = DESTINATIONS.map((path) => createRoute({ getParentRoute: () => rootRoute, path }))
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: detailPath, component: View }),
      ...routes,
    ]),
    history: createMemoryHistory({ initialEntries: [`/profiles/${PROFILE_ID}`] }),
  })
  await router.load()

  const markup = withDocument(() =>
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

  // A thrown render becomes an empty string inside the router's boundary, and an
  // empty string contains none of the sentences this file is about.
  expect(markup.length).toBeGreaterThan(200)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('a profile page that cannot show a profile', () => {
  it('says it could not load when the request failed', async () => {
    const body = await render('failed')

    expect(body).toContain('could not load this profile')
    expect(body).toContain('the request to the controlplane failed')
  })

  // The assertion the page-level half of this file turns on. A request that
  // never arrived is not evidence the repo stopped declaring the profile, so the
  // git-source hint must be absent - it is an instruction to go and read a file
  // that will say nothing about the outage.
  it('never blames the git source on a failed request', async () => {
    const body = await render('failed')

    expect(body).not.toContain('profile not found')
    expect(body).not.toContain('removed from the git source')
  })

  // The other half: when the controlplane does answer, and answers with a list
  // this profile is not in, the git-source hint is the right one. `konfig.hcl`
  // is the only way a profile exists - nothing can be written over the API or
  // from the console - so DetailNotFound's default is correct here, unlike on
  // the agent page.
  it('says the profile was not found, and points at the repo, when the list came back without it', async () => {
    const body = await render('gone')

    expect(body).toContain('profile not found')
    expect(body).toContain('removed from the git source')
    expect(body).not.toContain('could not load this profile')
  })

  it('says neither while the request is still in flight', async () => {
    const body = await render('loading')

    expect(body).not.toContain('profile not found')
    expect(body).not.toContain('could not load this profile')
    // Positively the loading branch, so this cannot be satisfied by a render
    // that produced nothing at all.
    expect(body).toContain('loading profile')
  })

  // The regression the isLoading → isPending migration exists for. `isLoading`
  // is false for a first load React Query has not started, so a page branching
  // on it walked past its skeleton into the `!profile` branch and told an
  // operator their repo no longer declares this profile. The console had asked
  // nobody anything at that point.
  it('reads a first load that has not started as loading, not as a missing profile', async () => {
    const body = await render('paused')

    expect(body).not.toContain('profile not found')
    expect(body).not.toContain('removed from the git source')
    expect(body).not.toContain('could not load this profile')
    expect(body).toContain('loading profile')
  })

  // Both dead ends replace the whole page, the chrome's own back link included,
  // so the way out has to be in the card.
  it('offers a way back to the list from either dead end', async () => {
    expect(await render('gone')).toContain('back to profiles')
    expect(await render('failed')).toContain('back to profiles')
  })

  // The three readings pairwise, because "the wrong sentence is absent" is the
  // weaker half of the promise: a component that throws renders as the empty
  // string and satisfies every not.toContain above.
  it('renders three distinguishable pages, not two and a blank', async () => {
    const [failed, gone, loading] = await Promise.all([
      render('failed'),
      render('gone'),
      render('loading'),
    ])

    expect(new Set([failed, gone, loading]).size).toBe(3)
  })
})

describe('the panels of a profile page that loaded', () => {
  it('shows the profile, its document and its includes', async () => {
    const body = await render('loaded')

    expect(body).toContain('Web-Tier.EU')
    expect(body).toContain('firewall')
    expect(body).toContain('applied in this order')
  })

  // The panel-level half of the file, and the same contract as the page-level
  // one. "no agent matches this selector" is a statement about the operator's
  // selector; a fleet read that failed is not entitled to make it.
  it('never reads a failed fleet as a selector that matches nothing', async () => {
    const body = await render('loaded', { fleet: 'failed' })

    expect(body).toContain('the fleet could not be loaded from the controlplane')
    expect(body).not.toContain('no agent matches this selector')
    expect(body).not.toContain('converges nowhere today')
  })

  // ...and the positive case, so the fix cannot be "never say it": a fleet that
  // answered, with nothing matching, is exactly when the sentence is true.
  it('says the selector matches nothing when the fleet answered that', async () => {
    const body = await render('loaded', { fleet: 'empty' })

    expect(body).toContain('no agent matches this selector')
    expect(body).not.toContain('the fleet could not be loaded')
  })

  // A fleet still on its way is a third reading. Shown as either of the other
  // two it is a wrong answer the page then silently corrects, which teaches an
  // operator to distrust both.
  it('shows neither reading while the fleet is still in flight', async () => {
    const body = await render('loaded', { fleet: 'loading' })

    expect(body).not.toContain('no agent matches this selector')
    expect(body).not.toContain('the fleet could not be loaded')
    expect(body).toContain('loading the fleet')
  })

  // The layer order is provenance: it answers "which profile decides a resource
  // two of them declare". Gated on a successful fleet read, the whole section
  // disappeared on an outage with nothing saying why, so the answer was absent
  // rather than unknown.
  it('keeps the layer-order section and says why it cannot be ordered when the fleet failed', async () => {
    const body = await render('loaded', { fleet: 'failed' })

    expect(body).toContain('applied in this order')
    expect(body).toContain('in what order they are applied, is unknown')
  })

  // Which end of the numbered list wins. A bare 1,2,3 reads as a ranking, and
  // an operator taking row 1 for the strongest layer has it exactly backwards.
  it('says which direction the stack is applied in', async () => {
    const body = await render('loaded', { fleet: 'loaded' })

    expect(body).toContain('applied top to bottom')
    expect(body).toContain('a later profile overrides a resource an earlier one declares')
  })

  // The include-args check depends on the modules read, and its absence is not
  // neutral: no warning markers reads as "nothing is wrong with any of these
  // includes", which is an answer the console does not have.
  it('says why include args are unchecked when the modules failed', async () => {
    const body = await render('loaded', { modules: 'failed' })

    expect(body).toContain('modules could not be loaded, so include args are unchecked')
  })

  it('says the args are still being checked while the modules are on their way', async () => {
    const body = await render('loaded', { modules: 'loading' })

    expect(body).toContain('checking args…')
    expect(body).not.toContain('modules could not be loaded')
  })

  // An include argument the operator deliberately set to nothing. Rendered
  // straight, it was a key with blank space beside it - indistinguishable from
  // unset, so the page showed the module's default applying while the host gets
  // the empty string. This is the falsy-override misreport, and it is the one
  // thing a page whose whole job is "what will this host actually get" cannot
  // do.
  it('renders an argument set to the empty string as set, not as blank', async () => {
    const body = await render('loaded')

    expect(body).toContain('banner')
    expect(body).toContain('(empty)')
  })
})
