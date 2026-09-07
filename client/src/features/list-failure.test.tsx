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

import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'

import { agentKeys } from './agents/queries'
import { auditKeys } from './audit/queries'
import { fileKeys } from './files/queries'
import { jobKeys } from './jobs/queries'
import { moduleKeys } from './modules/queries'
import { orchestrationKeys } from './orchestrations/queries'
import { profileKeys } from './profiles/queries'
import { reactorKeys } from './reactors/queries'
import { scheduleKeys } from './schedules/queries'
import { userKeys } from './account/queries'
import { valueKeys } from './values/queries'

import { View as Audit } from './audit/views/View'
import { View as Files } from './files/views/View'
import { View as Jobs } from './jobs/views/View'
import { View as Modules } from './modules/views/View'
import { View as Orchestrations } from './orchestrations/views/View'
import { View as Profiles } from './profiles/views/View'
import { View as Reactors } from './reactors/views/View'
import { View as Runs } from './orchestrations/orchestration-runs/View'
import { View as Schedules } from './schedules/views/View'
import { View as Values } from './values/views/View'

// Ten list pages, one contract, and it is the contract the console got wrong for
// long enough to be worth a file of its own: *a failed fetch is not an empty
// list*.
//
// Both states leave the page with no rows, so for a long time both rendered the
// same friendly first-run panel - "no reactors yet, declare one in your
// konfig.hcl". An operator reading that on an unreachable controlplane is being
// sent to their config repo to fix a repo that is fine, while the thing that is
// actually broken says nothing at all. The error copy sends them to the
// controlplane instead, which is the only useful thing the page knows.
//
// The tests are written as one table rather than ten files because it is one
// promise. What each page contributes is its own noun and its own first-run
// sentence, and the assertion that matters is that those two never swap places.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off, every seeded error below renders as a loading skeleton and every
// assertion here passes against three grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

interface Page {
  // The route the page is mounted at, which is also the name in the test output.
  path: string
  component: FunctionComponent
  // The query whose failure the page has to survive. Failed for real - the query
  // runs and rejects - so the cache lands exactly where an unreachable
  // controlplane leaves it rather than in a hand-assembled lookalike.
  failing: readonly unknown[]
  // Everything else the page reads, seeded empty: these are the neighbouring
  // panels, and none of them is what any of this is about.
  quiet?: readonly (readonly unknown[])[]
  // The reads that are not lists and cannot be seeded empty. The audit page is
  // the only one: it gates itself on the caller's role, and an account it cannot
  // read is a member, who is shown the access notice instead of the table this
  // file is about.
  account?: unknown
  // The noun the error row names. `ListError` builds "<subject> could not be
  // loaded", so this is also the assertion that the right list reported.
  subject: string
  // A phrase from the first-run panel that must NOT appear alongside the error.
  firstRun: string
}

// The audit key carries its filter, and the page's unfiltered default is what
// renders on arrival: no action, no window, the first page of 25.
const AUDIT_DEFAULT = auditKeys.list({
  action: undefined,
  since: undefined,
  limit: 25,
  offset: 0,
})

const pages: Page[] = [
  {
    path: '/files',
    component: Files,
    failing: fileKeys.all,
    quiet: [fileKeys.gitSource, profileKeys.all, moduleKeys.all],
    subject: 'artifacts',
    firstRun: 'no artifacts yet',
  },
  {
    path: '/values',
    component: Values,
    failing: valueKeys.all,
    quiet: [agentKeys.all],
    subject: 'values',
    firstRun: 'no values yet',
  },
  {
    path: '/profiles',
    component: Profiles,
    failing: profileKeys.all,
    quiet: [moduleKeys.all, agentKeys.all],
    subject: 'profiles',
    firstRun: 'no profiles yet',
  },
  {
    path: '/modules',
    component: Modules,
    failing: moduleKeys.all,
    quiet: [profileKeys.all],
    subject: 'modules',
    firstRun: 'no modules yet',
  },
  {
    path: '/automation',
    component: Reactors,
    failing: reactorKeys.all,
    subject: 'reactors',
    firstRun: 'no reactors yet',
  },
  {
    path: '/automation/schedules',
    component: Schedules,
    failing: scheduleKeys.all,
    quiet: [orchestrationKeys.all],
    subject: 'schedules',
    firstRun: 'no schedules yet',
  },
  {
    path: '/automation/orchestrations',
    component: Orchestrations,
    failing: orchestrationKeys.all,
    quiet: [orchestrationKeys.runs],
    subject: 'orchestrations',
    firstRun: 'no orchestrations yet',
  },
  {
    path: '/orchestration-runs',
    component: Runs,
    failing: orchestrationKeys.runs,
    subject: 'runs',
    firstRun: 'no runs yet',
  },
  {
    path: '/jobs',
    component: Jobs,
    failing: jobKeys.list(1),
    subject: 'jobs',
    firstRun: 'no jobs yet',
  },
  {
    path: '/audit',
    component: Audit,
    failing: AUDIT_DEFAULT,
    account: { id: 'u-1', role: 'owner' },
    subject: 'the audit log',
    firstRun: 'nothing recorded yet',
  },
]

// Every destination any of these pages links to. The router resolves each `to`
// at render, and an unknown one throws into the error boundary - which renders
// an empty string and would quietly satisfy every `not.toContain` below.
const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/automation',
  '/automation/orchestrations',
  '/automation/schedules',
  '/documentation',
  '/events',
  '/files',
  '/jobs',
  '/jobs/$jobId',
  '/modules',
  '/modules/$moduleId',
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/orchestrations/$orchestrationId',
  '/profiles',
  '/profiles/$profileId',
  '/reactors/$reactorId',
  '/schedules/$scheduleId',
  '/source',
  '/values',
  '/values/$valueId',
  '/access/organisation',
] as const

// The files page reads the signed-in account to decide whether to offer a delete
// column, and AuthProvider reads it from a cookie at construction. There is no
// DOM here, so the document is the smallest thing that satisfies that read: no
// cookie, no account, which is the least privileged reading and the one that
// leaves the page's error row exactly where it is.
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

async function render(page: Page, mode: 'failed' | 'empty'): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  for (const key of page.quiet ?? []) client.setQueryData(key, [])
  if (page.account) client.setQueryData(userKeys.current, page.account)

  if (mode === 'failed') {
    await client.prefetchQuery({
      queryKey: page.failing,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    // The shapes the paged endpoints answer with. Everything else is a bare
    // list, and an empty one is an empty list either way.
    client.setQueryData(page.failing, page.path === '/audit' ? { entries: [], total: 0 } : [])
    if (page.path === '/jobs') client.setQueryData(page.failing, { items: [], total: 0, limit: 25 })
  }

  const rootRoute = createRootRoute()
  const routes = DESTINATIONS.filter((path) => path !== page.path).map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: page.path, component: page.component }),
      ...routes,
    ]),
    history: createMemoryHistory({ initialEntries: [page.path] }),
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
  // empty string contains neither the error copy nor the first-run copy - so it
  // would pass half of every test below without rendering a page at all.
  expect(markup.length).toBeGreaterThan(500)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe.each(pages.map((page) => [page.path, page] as const))(
  '%s when the controlplane cannot be reached',
  (_path, page) => {
    it('names the controlplane rather than offering the first-run panel', async () => {
      const body = await render(page, 'failed')

      expect(body).toContain(`${page.subject} could not be loaded`)
      expect(body).toContain('the request to the controlplane failed')
      expect(body).not.toContain(page.firstRun)
    })

    // The other half, and the reason the assertion above is about *which* state
    // rendered rather than about a string that is simply absent: the first-run
    // panel is genuinely reachable, and on an empty list it is the right answer.
    it('does offer the first-run panel for a list that is genuinely empty', async () => {
      const body = await render(page, 'empty')

      expect(body).toContain(page.firstRun)
      expect(body).not.toContain('could not be loaded')
    })

    // The two states are also different sentences on purpose. If a page ever
    // renders both at once the operator gets contradictory instructions in
    // adjacent rows of one table, which is worse than either alone.
    it('never shows both readings at once', async () => {
      const failed = await render(page, 'failed')
      const empty = await render(page, 'empty')

      expect(failed).not.toBe(empty)
      expect(failed.includes(page.firstRun) && failed.includes('could not be loaded')).toBe(false)
    })
  },
)
