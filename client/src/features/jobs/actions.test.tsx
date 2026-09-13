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

import type { Job, Role } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { jobKeys } from './queries'
import { cancelOutcome, failedSummary } from './components/JobActions'
import { View as JobDetail } from './views/Detail'

// The console's two write paths onto a fan-out, and the two sentences that
// decide whether an operator trusts them.
//
// Both endpoints do something narrower than their verb suggests. `rerun`
// re-dispatches *only the agents that failed*, by id, so it is not "run this
// again"; `cancel` stops the waves that have not gone out and cannot recall the
// ones that have, so it is not "cancelled". The controlplane is careful about
// both - its own comment calls answering "cancelled" a lie an operator acts on
// - and this file is here so the console does not undo that care in the copy.

const JOB_ID = 'j-1'

// The signed-in account comes out of the Authorization cookie's JWT, so a role
// is expressed here the way the app actually reads one: a token, not a mock.
// No `exp`, so it never expires out from under the test.
function token(role: Role): string {
  const claims = { user_id: 'u-1', organisation_id: 'o-1', email: 'a@b.test', role }
  return `x.${btoa(JSON.stringify(claims))}.y`
}

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_ID,
    organisation_id: '00000000-0000-0000-0000-000000000000',
    function: 'restart-web',
    targets: 3,
    created_at: '2026-08-26T08:00:00Z',
    returned: 3,
    total: 3,
    complete: true,
    failed: 1,
    agents: [
      { agent_id: 'web-01', task_id: 't-1', status: 'completed', result: 'ok' },
      { agent_id: 'web-02', task_id: 't-2', status: 'completed', result: 'ok' },
      { agent_id: 'web-03', task_id: 't-3', status: 'failed', error: 'unit failed to start' },
    ],
    ...overrides,
  } as Job
}

// AuthProvider reads the cookie at construction and there is no DOM here, so
// the document is stubbed for exactly the read it makes.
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

async function render(role: Role | 'signed-out', record: Job): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(jobKeys.detail(JOB_ID), record)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs/$jobId', component: JobDetail }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/jobs/${JOB_ID}`] }),
  })
  await router.load()

  const cookie = role === 'signed-out' ? '' : `Authorization=${token(role)}`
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

  // A thrown render becomes an empty string inside the router's boundary, which
  // would satisfy every `not.toContain` below against no page at all.
  expect(markup.length).toBeGreaterThan(200)

  return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

describe('who is offered the job actions', () => {
  // Both routes are RequireManager on the controlplane. Showing a member a
  // button that answers 403 is a worse answer than showing them none.
  it('offers neither to a member', async () => {
    const body = await render('member', job({ complete: false }))

    expect(body).not.toContain('re-run failed agents')
    expect(body).not.toContain('stop remaining waves')
  })

  it('offers neither to a signed-out reader', async () => {
    const body = await render('signed-out', job({ complete: false }))

    expect(body).not.toContain('re-run failed agents')
    expect(body).not.toContain('stop remaining waves')
  })

  it('offers both to a manager on a job still in flight with failures', async () => {
    const body = await render('admin', job({ complete: false }))

    expect(body).toContain('re-run failed agents')
    expect(body).toContain('stop remaining waves')
  })
})

describe('which action a job is eligible for', () => {
  // `rerun` answers 400 "nothing to rerun: no agent failed this job" when
  // nothing failed, so the button is not offered in the state that guarantees
  // a refusal.
  it('does not offer a re-run when nothing failed', async () => {
    const body = await render('owner', job({ failed: 0, agents: [], returned: 3 }))

    expect(body).not.toContain('re-run failed agents')
  })

  // There are no waves left to stop once every agent has returned.
  it('does not offer to stop a job that has completed', async () => {
    const body = await render('owner', job({ complete: true }))

    expect(body).not.toContain('stop remaining waves')
    expect(body).toContain('re-run failed agents')
  })

  // The roll-up the list endpoint sends stands in when the per-agent array is
  // absent, so the button does not vanish on a render fed by a cached list row.
  it('offers a re-run from the roll-up alone, with no agent array', async () => {
    const body = await render('owner', job({ complete: false, agents: undefined, failed: 4 }))

    expect(body).toContain('re-run failed agents')
  })
})

// The copy is asserted on the pure helpers rather than through the dialog,
// because ConfirmDialog's content only exists once the trigger is clicked and
// there is nothing to click in static markup. These are the two sentences the
// endpoints' own comments are about.
describe('what a stop actually claims', () => {
  // The controlplane refuses to say "cancelled" because waves already on hosts
  // still run. An operator who reads "cancelled" and walks away from a
  // half-applied fleet has been misled by the console, not by the server.
  it('never reports a job as cancelled when waves were already dispatched', () => {
    const said = cancelOutcome(7)

    expect(said).toContain('7 agents')
    expect(said).toContain('will still run it')
    expect(said).not.toContain('cancelled')
  })

  // The one case where nothing is running: no wave had gone out, so there is
  // nothing left applying anywhere.
  it('says so plainly when nothing had been dispatched', () => {
    expect(cancelOutcome(0)).toBe('cancelling: no agent had been sent this job yet')
  })

  it('does not pluralise a single dispatched agent', () => {
    expect(cancelOutcome(1)).toContain('1 agent already had it')
  })
})

describe('what a re-run names', () => {
  it('names every failed host while the list is short enough to read', () => {
    const said = failedSummary([
      { agent_id: 'web-03', task_id: 't-3', status: 'failed' },
      { agent_id: 'db-01', task_id: 't-4', status: 'failed' },
    ])

    expect(said).toBe('web-03, db-01')
  })

  // Forty names would push the confirm button off the dialog; three plus a
  // count is still enough to recognise which hosts these are.
  it('names the first few and counts the rest', () => {
    const said = failedSummary(
      ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
        agent_id: id,
        task_id: `t-${i}`,
        status: 'failed' as const,
      })),
    )

    expect(said).toBe('a, b, c and 2 more')
  })

  it('says nothing when nothing failed', () => {
    expect(failedSummary([])).toBe('')
  })
})
