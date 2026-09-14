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
import { Layers } from 'lucide-react'

import type { Agent, Module, Profile } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Table, TableHeader } from '@/components/ui/table'
import { ListBody } from '@/components/List'

import { agentKeys } from '@/features/agents/queries'
import { moduleKeys } from '@/features/modules/queries'
import { profileKeys } from '../queries'
import { View } from './View'

// A profile is a bundle of config, and the interesting column on this page is
// the one nobody wrote down: which hosts it applies to. That is decided by the
// facts the agents report, so the console computes it, and a computed column has
// a failure mode a fetched one does not - it can answer confidently from a fleet
// it never read.
//
// The reading this file exists to stop is "0 agents" on every row. A profile
// matching nothing is real, common and usually a mistake the operator wants to
// find, so the page has to say it out loud; but the same 0 falls out of
// `agentsMatching(selector, [])` when the fleet query failed or has not answered
// yet, and a whole page of profiles reaching no machine reads as a fleet-wide
// misconfiguration rather than as one request that did not come back. The three
// have to be three readings.
//
// features/list-failure.test.tsx already pins the other half of §1 for this page
// (a failed profile list must not render the first-run panel). What is here is
// what that file does not cover: the pending reading, the no-matches reading, and
// every reading of the agents column.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off, every seeded error below renders as a loading skeleton and every
// assertion about error copy passes against three grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// Mixed case on purpose, in both halves. The name comes out of the operator's
// konfig.hcl and the fact value comes off a machine, so both are data: index.css
// lowercases headings, badges, table heads, card titles and tooltips, and a
// selector shown as `environment equals prod` is not a restyle of what the
// operator wrote - it is the console misreporting the exact string their
// selectors are matched against.
const WEB: Profile = {
  id: 'p-web',
  name: 'Web-Tier-Prod',
  selector: { requirements: [{ fact: 'environment', operator: 'equals', value: 'PROD' }] },
  document: 'file "motd" {}',
  // One include the organisation declares and one it does not, so the row has
  // exactly one include issue to report.
  includes: [
    { module: 'nginx', args: {} },
    { module: 'tls', args: {} },
  ],
  priority: 10,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
}

// The selector no agent can satisfy: this fleet reports no `role` at all. The
// row it draws is the one an operator opens this page to find.
const ORPHAN: Profile = {
  ...WEB,
  id: 'p-orphan',
  name: 'db-tier',
  selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'db' }] },
  includes: [],
}

// A selector with no requirements at all, which is the most common selector
// there is and the one that must never be softened: pkg/targeting matches every
// agent on an empty requirement list, so "all agents" is the truth rather than a
// rendering shortcut. `requirements: null` because a nil Go slice marshals that
// way, which is exactly how this profile arrives over the wire.
const EVERYTHING: Profile = {
  ...WEB,
  id: 'p-all',
  name: 'baseline',
  selector: { requirements: null as unknown as [] },
  includes: [],
}

const MODULES: Module[] = [
  {
    id: 'm-nginx',
    name: 'nginx',
    document: '',
    parameters: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
]

// One agent, reporting the fact WEB asks for and not the one ORPHAN asks for.
const FLEET: Agent[] = [
  {
    id: 'a-1',
    name: 'web-01',
    status: 'online',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-01-02T00:00:00Z',
    facts: { environment: 'PROD' },
  } as Agent,
]

// Every destination this page links to. The router resolves each `to` at render
// and an unknown one throws into the error boundary, which renders an empty
// string - and an empty string satisfies every `not.toContain` below.
const DESTINATIONS = [
  '/documentation',
  '/modules',
  '/profiles',
  '/profiles/$profileId',
  '/values',
] as const

// AuthProvider reads the signed-in account off a cookie at construction, and
// there is no DOM here. The smallest document that satisfies that read is one
// with no cookie, which is the least privileged reading.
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

type State =
  // Everything answered.
  | 'loaded'
  // The profile list itself is still in flight.
  | 'loading'
  // The profile list failed.
  | 'failed'
  // The controlplane answered, with nothing.
  | 'empty'
  // Profiles are fine; the fleet has not answered yet.
  | 'fleet-loading'
  // Profiles are fine; the fleet query rejected.
  | 'fleet-failed'
  // Profiles are fine; the module list rejected, so no include can be checked.
  | 'modules-failed'

async function render(state: State): Promise<{ markup: string; text: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (state === 'fleet-failed') {
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state !== 'fleet-loading') {
    client.setQueryData(agentKeys.all, FLEET)
  }

  if (state === 'modules-failed') {
    await client.prefetchQuery({
      queryKey: moduleKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(moduleKeys.all, MODULES)
  }

  if (state === 'failed') {
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'empty') {
    client.setQueryData(profileKeys.all, [])
  } else if (state !== 'loading') {
    client.setQueryData(profileKeys.all, [WEB, ORPHAN, EVERYTHING])
  }

  const rootRoute = createRootRoute()
  const routes = DESTINATIONS.filter((destination) => destination !== '/profiles').map(
    (destination) => createRoute({ getParentRoute: () => rootRoute, path: destination }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/profiles', component: View }),
      ...routes,
    ]),
    history: createMemoryHistory({ initialEntries: ['/profiles'] }),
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

  // A component that throws renders as the empty string inside the router's
  // boundary, and the empty string contains nothing at all - so it would pass
  // every absence assertion in this file without rendering a page.
  expect(markup.length).toBeGreaterThan(500)

  return {
    markup,
    text: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

// The sentence each reading of the agents column owns, so a test can name the
// reading rather than a digit. A digit is useless here: the table also carries
// priorities and dates, so `toContain('0')` is true of a page that never counted
// anything.
const ZERO = 'no agent matches this selector'
const UNKNOWN = 'the fleet could not be loaded'
const COUNTING = 'not counted yet'

describe('the agents a profile applies to', () => {
  // The headline. Three separate facts, three separate sentences, and the two
  // that used to collapse into each other are the two that matter: a fleet the
  // console could not read looked exactly like a selector that matches nothing,
  // so an unreachable controlplane presented as every profile in the repo
  // targeting no machine.
  it('separates a selector that matches nothing from a fleet it could not read', async () => {
    const loaded = await render('loaded')
    const unknown = await render('fleet-failed')
    const counting = await render('fleet-loading')

    expect(loaded.text).toContain(ZERO)
    expect(loaded.text).not.toContain(UNKNOWN)
    expect(loaded.text).not.toContain(COUNTING)

    expect(unknown.text).toContain(UNKNOWN)
    expect(unknown.text).not.toContain(ZERO)

    expect(counting.text).toContain(COUNTING)
    expect(counting.text).not.toContain(ZERO)
    expect(counting.text).not.toContain(UNKNOWN)
  })

  // ...and pairwise, because "the wrong sentence is absent" is the weaker half:
  // three readings that render the same page would satisfy every assertion
  // above.
  it('renders three distinguishable readings', async () => {
    const bodies = [
      (await render('loaded')).text,
      (await render('fleet-failed')).text,
      (await render('fleet-loading')).text,
    ]

    expect(new Set(bodies).size).toBe(3)
  })

  // The zero has to be the profile's own, not the page's. One of these three
  // profiles matches nothing; the other two match the one agent in the fleet,
  // one of them through a selector with no requirements at all. A page reading
  // the fleet wrongly would either say it three times or not at all.
  it('reports the zero for exactly the profile that matches nothing', async () => {
    const { text } = await render('loaded')

    expect(text.match(new RegExp(ZERO, 'g'))).toHaveLength(1)
  })

  // A failed fleet is not a reason to hide config that loaded fine: the profiles
  // are what the operator came for, and the one column that depends on the fleet
  // is the only thing entitled to go quiet.
  it('keeps the profiles on the page when only the fleet is unreachable', async () => {
    const { text } = await render('fleet-failed')

    expect(text).toContain('Web-Tier-Prod')
    expect(text).toContain('db-tier')
    expect(text).not.toContain('profiles could not be loaded')
    expect(text).not.toContain('no profiles yet')
  })

  // An empty requirement list matches every agent - that is what pkg/targeting
  // does and what lib/selector.ts mirrors - so "all agents" is a fact rather
  // than a shrug, and the count beside it has to agree with it. The danger is
  // the other direction: a summary that said "all agents" while the column said
  // 0 would be the page contradicting itself about the most consequential
  // selector an operator can write.
  it('says an empty selector matches all agents, and counts them', async () => {
    const { text } = await render('loaded')

    expect(text).toContain('all agents')
    // The fleet holds one agent, so the two profiles with a satisfiable
    // selector each report 1 and only the third reports the zero reading.
    expect(text.match(new RegExp(ZERO, 'g'))).toHaveLength(1)
  })
})

describe('the profile list', () => {
  // The pending reading, which is the one `isLoading` used to lose: v5's
  // isLoading is `isPending && isFetching`, so a first load that is paused
  // rather than in flight - an offline browser, a retry in backoff - left it
  // false with no data and the branch fell through to the first-run panel. An
  // offline laptop told the operator their config repo declares nothing.
  it('reads as loading, and never as an empty repo, while the list is in flight', async () => {
    const { markup, text } = await render('loading')

    expect(text).toContain('loading profiles')
    expect(text).not.toContain('no profiles yet')
    expect(text).not.toContain('profiles could not be loaded')
    // §2: the element whose content is being swapped is the one that has to say
    // so, and ListBody owns it. Without it a screen reader is told nothing at
    // all while the table fills in.
    expect(markup).toContain('aria-busy="true"')
  })

  // The four §1 readings this page can reach with no filter typed, pairwise.
  it('renders four distinguishable readings', async () => {
    const bodies = [
      (await render('loading')).text,
      (await render('failed')).text,
      (await render('empty')).text,
      (await render('loaded')).text,
    ]

    expect(new Set(bodies).size).toBe(4)
  })

  // A profile name comes out of the operator's konfig.hcl and a fact value comes
  // off a machine. Both land in the table, and the selector lands inside a
  // tooltip trigger, which index.css lowercases - so the trigger carries
  // `data-verbatim` or the console quietly restates the exact string the
  // operator's selectors are matched against. There is no CSS in this test run,
  // so what is asserted is the escape hatch being present on the element that
  // holds the value, plus the casing surviving the render path itself.
  it('renders a profile name and a fact value exactly as they were written', async () => {
    const { markup } = await render('loaded')

    expect(markup).toContain('Web-Tier-Prod')
    expect(markup).toContain('environment equals PROD')
    expect(markup).not.toContain('web-tier-prod')
    expect(markup).not.toContain('environment equals prod')
    expect(markup).toMatch(/data-verbatim[^>]*>[^<]*environment equals PROD/)
  })
})

describe('include issues', () => {
  // The badge is a claim about the operator's konfig.hcl: this profile names a
  // module that does not exist, or passes an arg the module has no parameter
  // for. WEB names one module the organisation declares and one it does not.
  it('flags the include that names a module the organisation does not declare', async () => {
    const { text } = await render('loaded')

    expect(text).toContain('1 include issue')
  })

  // And the other half, which is the same honesty problem as the agents column
  // one cell over: with no module list there is nothing to check an include
  // against, so every include would be flagged as unknown. The page drops the
  // badges rather than inventing typos - but the absence of a warning is itself
  // a reading ("nothing is wrong with any of these"), so it says why.
  it('says the args are unchecked rather than flagging every include or none', async () => {
    const { text } = await render('modules-failed')

    expect(text).toContain('modules could not be loaded, so include args are unchecked')
    expect(text).not.toContain('include issue')
    // The list itself is untouched: one failed neighbour is not a reason to
    // stop showing the profiles.
    expect(text).toContain('Web-Tier-Prod')
    expect((await render('loaded')).text).not.toContain('include args are unchecked')
  })
})

// The no-matches reading, pinned at the props the page hands ListBody rather
// than by typing into the page: there is no DOM in this test run and the search
// text is local state, so there is no way to drive the box from here. What is
// worth pinning is the contract - a filter that excluded everything must not
// render the first-run panel, because an operator who searched and saw "no
// profiles yet" reads it as a repo the controlplane never synced and goes
// looking for a problem that does not exist. The props below are the ones
// View.tsx passes; the copy is ListBody's.
describe('the profile list when a search excludes everything', () => {
  function renderBody(filtered: boolean) {
    return renderToStaticMarkup(
      <Table>
        <TableHeader />
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered={filtered}
          colSpan={7}
          subject="profiles"
          empty={{
            icon: Layers,
            title: 'no profiles yet',
            hint: "declare profiles in your config repo's konfig.hcl; the controlplane syncs them here.",
          }}
        />
      </Table>,
    ).replace(/<[^>]+>/g, ' ')
  }

  it('says no profiles match the search, and not that there are none', () => {
    expect(renderBody(true)).toContain('no profiles match your search')
    expect(renderBody(true)).not.toContain('no profiles yet')
  })

  it('still offers the first-run panel when nothing is being filtered', () => {
    expect(renderBody(false)).toContain('no profiles yet')
    expect(renderBody(false)).not.toContain('match your search')
  })
})
