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

import type { Job, JobAgentResult } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'

import { jobKeys, jobQuery } from './queries'
import { View as Jobs } from './views/View'
import { View as JobDetail } from './views/Detail'

// The two job surfaces, and the four readings they used to get wrong.
//
// A job is one command fanned out across the fleet over NATS, so it has no
// status of its own: it has agents that answered well, agents that answered
// badly and agents that have not answered yet. Every bug this file pins comes
// from collapsing two of those into one.
//
//   - the detail page held a fifth copy of the console's status-to-colour map,
//     and that copy answered `secondary` for `completed` - so an agent that did
//     exactly what it was told wore the same grey pill as one that has not
//     started - and `default`, the solid primary pill that means nothing, for
//     any status it could not place.
//   - the list page counted failures out of `job.agents`, which the list
//     endpoint sends as `null`, so it always found none: a run where two hosts
//     of a hundred failed read as a plain "complete".
//   - the detail page branched `if (isError || !job)`, telling an operator a
//     job "may have been removed from the git source" when the controlplane had
//     simply not answered - about an entity no git source declares.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it. Without this every seeded
// error below renders as a skeleton and the assertions pass against grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const JOB_ID = 'j-1'

// Every destination either page links to. The router resolves each `to` at
// render and an unknown one throws into the error boundary, which renders the
// empty string and would satisfy every not.toContain below.
const DESTINATIONS = ['/jobs', '/jobs/$jobId', '/agents', '/agents/$agentId'] as const

function agent(status: string, id: string, over: Partial<JobAgentResult> = {}): JobAgentResult {
  return { agent_id: id, task_id: `t-${id}`, status, ...over } as JobAgentResult
}

// A job as GET /jobs/{id} really answers it: every agent's row, and `failed`
// left at the zero controlplane buildJobReport never overwrites.
function detailJob(agents: JobAgentResult[], over: Partial<Job> = {}): Job {
  const answered = agents.filter((a) => a.status === 'completed' || a.status === 'failed').length
  return {
    id: JOB_ID,
    organisation_id: '00000000-0000-0000-0000-000000000000',
    function: 'command',
    args: { command: 'systemctl restart Nginx' },
    targets: agents.length,
    created_at: '2026-09-01T10:00:00Z',
    agents,
    returned: answered,
    total: agents.length,
    complete: answered >= agents.length,
    failed: 0,
    ...over,
  } as Job
}

// AuthProvider reads the signed-in account off a cookie at construction. There
// is no DOM here, so the document is the smallest thing that satisfies that
// read: no cookie, no account, which is the least privileged reading.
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

interface Rendered {
  // The markup with its tags stripped, for reading the copy.
  text: string
  // The markup as it stands, for asserting on a variant's classes: the whole
  // point of several of these is which pill a status wears, and a pill's word
  // is identical in every colour.
  html: string
}

async function draw(
  path: string,
  component: FunctionComponent,
  client: QueryClient,
): Promise<Rendered> {
  const rootRoute = createRootRoute()
  const routes = DESTINATIONS.filter((p) => p !== path).map((p) =>
    createRoute({ getParentRoute: () => rootRoute, path: p }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path, component }),
      ...routes,
    ]),
    history: createMemoryHistory({
      initialEntries: [path.replace('$jobId', JOB_ID)],
    }),
  })
  await router.load()

  const html = withDocument(() =>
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

  // A thrown render becomes the empty string inside the router's boundary, and
  // an empty string contains none of the copy asserted below.
  expect(html.length).toBeGreaterThan(300)

  return {
    html,
    text: html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

// The four answers a detail read can give. `failed` is a real rejection rather
// than a hand-built error state; `gone` is the controlplane answering that
// there is no such job, which reaches the page as a resolved query holding
// nothing.
type Detail = 'loading' | 'failed' | 'gone' | { job: Job }

async function detail(state: Detail): Promise<Rendered> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (state === 'failed') {
    await client.prefetchQuery({
      ...jobQuery(JOB_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'gone') {
    client.setQueryData(jobKeys.detail(JOB_ID), null)
  } else if (state !== 'loading') {
    client.setQueryData(jobKeys.detail(JOB_ID), state.job)
  }

  return await draw('/jobs/$jobId', JobDetail, client)
}

async function list(jobs: Job[]): Promise<Rendered> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  client.setQueryData(jobKeys.list(1), { items: jobs, total: jobs.length, limit: 25, page: 1 })
  return await draw('/jobs', Jobs, client)
}

describe('a job whose fan-out partly failed', () => {
  const partly = detailJob([
    ...Array.from({ length: 98 }, (_, i) => agent('completed', `ok-${i}`)),
    agent('failed', 'web-01', { error: 'exit status 1' }),
    agent('failed', 'web-02', { error: 'exit status 1' }),
  ])

  it('reads as neither a success nor a failure', async () => {
    const { text } = await detail({ job: partly })

    expect(text).toContain('2 of 100 failed')
    // The two collapses. "complete" would hide the two hosts the page was
    // opened for; "all 100 failed" would send somebody to re-run a job that
    // worked on ninety-eight machines.
    expect(text).not.toContain('all 100 failed')
    expect(text).not.toMatch(/\bcomplete\b/)
  })

  it('puts the two failures above the ninety-eight that worked', async () => {
    const { text } = await detail({ job: partly })

    // Findable without scrolling ninety-eight rows: the failures sort first,
    // so the first agent id on the page is one of them.
    expect(text.indexOf('web-01')).toBeLessThan(text.indexOf('ok-0'))
    expect(text).toContain('failures first')
  })

  it('counts the failures honestly in the summary, from the rows', async () => {
    const { text } = await detail({ job: partly })

    // The detail endpoint sends `failed: 0` regardless, so a page trusting
    // that field would print "failed 0" beside two failed cards.
    expect(text).toContain('still to answer')
    expect(text).not.toMatch(/failed\s+0\b/)
  })

  // The id is what goes into a ticket or a CLI, and a uuid wrapped over two
  // lines of a narrow aside is easy to half-select. The button is icon-only, so
  // its name is the whole of what a screen reader gets.
  it('offers the job id to the clipboard with a named button', async () => {
    const { html } = await detail({ job: partly })

    expect(html).toContain('aria-label="copy job id"')
  })
})

describe('the colour a per-agent status wears', () => {
  // The fifth copy of the console's status map lived on this page and answered
  // `secondary` for `completed`: the same grey `pending`, `offline` and
  // `skipped` wear, all three of which mean "no outcome to report". An agent
  // that did its job has an outcome, and it is the best one the page has.
  it('gives a completed agent the success pill rather than the neutral grey', async () => {
    const { html } = await detail({ job: detailJob([agent('completed', 'web-01')]) })

    expect(html).toContain('text-success')
    expect(html).not.toContain('bg-secondary text-secondary-foreground')
  })

  it('gives a failed agent the console-wide failure pill', async () => {
    const { html } = await detail({
      job: detailJob([agent('failed', 'web-01', { error: 'exit status 1' })]),
    })

    expect(html).toContain('text-destructive')
    expect(html).not.toContain('text-success')
  })

  // A newer agent can report a status this console has never heard of. The old
  // fallthrough was `default` - the solid primary pill - which is the loudest
  // thing on the page and means nothing at all; the shared map answers
  // `outline`, a bordered pill with no tint, and the word arrives as it was
  // sent.
  it('does not let an unrecognised status borrow a known reading', async () => {
    const { html, text } = await detail({ job: detailJob([agent('cancelled', 'web-01')]) })

    expect(text).toContain('cancelled')
    expect(html).not.toContain('bg-primary text-primary-foreground')
    expect(html).not.toContain('text-success')
  })
})

describe('a job whose results have not landed', () => {
  // The three readings that used to be one blank card. On a page that polls a
  // run in flight, "has not answered yet" is the common state and it is not a
  // result that went missing.
  it('tells an agent that has not answered from one that answered with nothing', async () => {
    const waiting = await detail({
      job: detailJob([agent('pending', 'web-01')], { complete: false }),
    })
    const silent = await detail({ job: detailJob([agent('completed', 'web-01')]) })

    expect(waiting.text).toContain('has not picked the task up yet')
    expect(silent.text).toContain('finished without sending any output')
    expect(waiting.text).not.toContain('finished without sending any output')
  })

  it('says how many targeted agents have no task yet', async () => {
    const { text } = await detail({
      job: detailJob([agent('completed', 'web-01')], {
        targets: 40,
        total: 40,
        complete: false,
      }),
    })

    expect(text).toContain('39 more targeted agents have no task yet')
  })

  // `agents` is `JobAgentResult[] | null` because the list endpoint sends the
  // key with a null value, and a cache entry from either endpoint can be the
  // one this page mounts on.
  it('does not crash on a null agents array', async () => {
    const { text } = await detail({
      job: detailJob([], { agents: null, returned: 0, total: 4, targets: 4, complete: false }),
    })

    expect(text).toContain('no agent has returned yet')
  })
})

describe('a job page that cannot show a job', () => {
  it('names the controlplane when the request failed', async () => {
    const { text } = await detail('failed')

    expect(text).toContain('could not load this job')
    expect(text).toContain('the request to the controlplane failed')
    // The bug this replaces: a failed request rendering the not-found card,
    // which blames a git source for an entity no git source declares.
    expect(text).not.toContain('job not found')
    expect(text).not.toContain('git source')
  })

  it('says not found only when the controlplane answered that', async () => {
    const { text } = await detail('gone')

    expect(text).toContain('job not found')
    expect(text).toContain('RETENTION_DAYS')
    expect(text).not.toContain('could not load this job')
    // A job is fleet history, so the default git-source hint is wrong for it in
    // the same way the agent page's is: it sends an operator to read a repo
    // that will never mention a run.
    expect(text).not.toContain('removed from the git source')
  })

  it('says neither while the request is in flight, and keeps the way out', async () => {
    const { text } = await detail('loading')

    expect(text).not.toContain('job not found')
    expect(text).not.toContain('could not load this job')
    expect(text).toContain('loading job')
    expect(text).toContain('jobs')
  })

  it('offers a way back from either dead end', async () => {
    expect((await detail('failed')).text).toContain('back to jobs')
    expect((await detail('gone')).text).toContain('back to jobs')
  })

  // "the wrong sentence is absent" is the weaker half of the promise: a
  // component that throws renders as the empty string and satisfies every
  // not.toContain above. What has to hold is that these are four pages.
  it('renders four distinguishable readings', async () => {
    const bodies = [
      (await detail('loading')).text,
      (await detail('failed')).text,
      (await detail('gone')).text,
      (await detail({ job: detailJob([agent('completed', 'web-01')]) })).text,
    ]

    for (const [i, body] of bodies.entries())
      for (const [j, other] of bodies.entries()) if (i !== j) expect(body).not.toBe(other)
  })
})

describe('the jobs list', () => {
  // The list endpoint sends `agents: null` and carries the failure count in
  // `failed`, because a list holding every agent's row would be the N+1 the
  // summary aggregate exists to avoid. The page used to count failures out of
  // that null, always find none, and print "complete".
  it('reports a partly failed run without every agent row to count', async () => {
    const { text } = await list([
      {
        id: 'j-1',
        organisation_id: '0',
        function: 'command',
        targets: 100,
        created_at: '2026-09-01T10:00:00Z',
        agents: null,
        returned: 100,
        total: 100,
        complete: true,
        failed: 2,
      } as Job,
    ])

    expect(text).toContain('2 of 100 failed')
    expect(text).not.toMatch(/\bcomplete\b/)
  })

  it('marks a clean run as a clean run', async () => {
    const { html, text } = await list([
      {
        id: 'j-2',
        organisation_id: '0',
        function: 'ping',
        targets: 3,
        created_at: '2026-09-01T10:00:00Z',
        agents: null,
        returned: 3,
        total: 3,
        complete: true,
        failed: 0,
      } as Job,
    ])

    expect(text).toContain('complete')
    expect(html).toContain('text-success')
  })

  // A run still going is neither of the above, and it was the loudest pill on
  // the page when it wore `default`.
  it('marks a run still in flight as in flight', async () => {
    const { html, text } = await list([
      {
        id: 'j-3',
        organisation_id: '0',
        function: 'state',
        targets: 100,
        created_at: '2026-09-01T10:00:00Z',
        agents: null,
        returned: 40,
        total: 100,
        complete: false,
        failed: 0,
      } as Job,
    ])

    expect(text).toContain('40/100 returned')
    expect(html).toContain('text-info')
  })

  // An operator's own run has no trigger, and the column says so in words. It
  // used to say it at half the muted tone, which is under AA contrast for a
  // phrase that answers the column's question.
  it('names an operator run at a readable contrast', async () => {
    const { html, text } = await list([
      {
        id: 'j-4',
        organisation_id: '0',
        function: 'ping',
        targets: 1,
        created_at: '2026-09-01T10:00:00Z',
        agents: null,
        returned: 1,
        total: 1,
        complete: true,
        failed: 0,
      } as Job,
    ])

    expect(text).toContain('an operator')
    expect(html).not.toContain('text-muted-foreground/50')
  })
})
