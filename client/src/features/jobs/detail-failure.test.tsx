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

import type { Job } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { jobKeys, jobQuery } from './queries'
import { View as JobDetail } from './views/Detail'

// The same promise `list-failure.test.tsx` makes for the ten list pages, and
// `agents/detail-failure.test.tsx` makes for the fleet: *a failed fetch is not
// an absent thing*. This page was the one in the console that still collapsed
// the two, and it collapsed them in the worst available direction - an
// unreachable controlplane rendered as "job not found" under DetailNotFound's
// default hint, "it may have been removed from the git source".
//
// That sentence is wrong twice over. It is wrong because the request never
// arrived, so nothing is entitled to claim the job is gone; and it is wrong
// because a job is append-only execution history that no git source ever
// declared, so even a genuinely missing job is not missing from a repo. An
// operator following it goes and greps a konfig.hcl for a run.
//
// The three readings are the whole file, and they are not interchangeable.

// Without this a seeded failure renders as the loading skeleton, because React
// Query optimistically resets a failed query to pending when an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const JOB_ID = 'j-1'

// A fan-out where one host of three failed: the shape the page exists for, and
// the one whose ordering is asserted below.
const job = {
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
} as Job

// `state` is the three answers the detail read can give, plus the moment before
// any of them. `failed` is a real rejection rather than a hand-built error
// state; `gone` is the controlplane answering that there is no such job, which
// reaches the page as a resolved query holding nothing.
type Detail = 'loaded' | 'failed' | 'gone' | 'loading'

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

async function render(state: Detail): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (state === 'failed') {
    await client.prefetchQuery({
      ...jobQuery(JOB_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'gone') {
    client.setQueryData(jobKeys.detail(JOB_ID), null)
  } else if (state === 'loaded') {
    client.setQueryData(jobKeys.detail(JOB_ID), job)
  }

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

  // AuthProvider because the page's actions are manager-gated and useAuth
  // throws without one - and the router's error boundary turns that throw into
  // an empty string, which is exactly what the length guard below exists to
  // catch. Signed out is the right default here: this file is about which
  // failure sentence the page prints, and no assertion in it concerns a button.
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

  // A thrown render becomes an empty string inside the router's boundary, and an
  // empty string contains none of the sentences this file is about - so it would
  // satisfy every negative assertion below against no page at all.
  expect(markup.length).toBeGreaterThan(200)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('a job page that cannot show a job', () => {
  it('says it could not load when the request failed', async () => {
    const body = await render('failed')

    expect(body).toContain('could not load this job')
    expect(body).toContain('the request to the controlplane failed')
  })

  // The assertion the file turns on. A request that never arrived is not
  // evidence that a job is gone, and it is certainly not evidence about a git
  // source that never held jobs in the first place.
  it('never claims the job is missing on a failed request', async () => {
    const body = await render('failed')

    expect(body).not.toContain('job not found')
    expect(body).not.toContain('removed from the git source')
  })

  // The other half: when the controlplane does answer, and answers that there
  // is no such job, "not found" is the right reading - with a hint that names
  // retention rather than a repo.
  it('says the job was not found when the controlplane answered that', async () => {
    const body = await render('gone')

    expect(body).toContain('job not found')
    expect(body).toContain('pruned after their retention window')
    expect(body).not.toContain('removed from the git source')
    expect(body).not.toContain('could not load this job')
  })

  // Neither state may be reached while the answer is still in flight. Flashing
  // "not found" for one paint and then the job teaches an operator to distrust
  // both readings.
  it('says neither while the request is still in flight', async () => {
    const body = await render('loading')

    expect(body).not.toContain('job not found')
    expect(body).not.toContain('could not load this job')
  })

  // Both dead ends leave a way out, for an operator who arrived from a bookmark
  // or from an orchestration step's job link.
  it('offers a way back to jobs from either dead end', async () => {
    expect(await render('gone')).toContain('back to jobs')
    expect(await render('failed')).toContain('back to jobs')
  })
})

// The success case, so the assertions above are about which branch rendered
// rather than about strings that never appear on this page.
describe('a job page that has its job', () => {
  it('shows the fan-out and neither failure reading', async () => {
    const body = await render('loaded')

    expect(body).toContain('restart-web')
    expect(body).toContain('3/3 returned')
    expect(body).not.toContain('job not found')
    expect(body).not.toContain('could not load this job')
  })

  // On a 200-agent fan-out the three hosts that failed are the page, and they
  // used to be rendered in whatever order the server held them - behind however
  // many successful converge reports happened to sort first.
  it('puts the failed agent above the ones that succeeded', async () => {
    const body = await render('loaded')

    expect(body.indexOf('web-03')).toBeGreaterThan(-1)
    expect(body.indexOf('web-03')).toBeLessThan(body.indexOf('web-01'))
  })
})
