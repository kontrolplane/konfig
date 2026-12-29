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

import { ApiError } from '@/lib/api'
import type { OrchestrationRun, OrchestrationRunStatus, StepResult } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'

import { orchestrationKeys, orchestrationRunQuery } from '@/features/orchestrations/queries'
import { View as Runs } from './View'
import { View as RunDetail } from './Detail'

// A run is an orchestration actually executing, and everything this file pins
// comes from one confusion: a run has in-flight states of its own, and they are
// not the request's.
//
// The request is pending, failed, or answered. The *run* is pending, running,
// succeeded or failed, and so is each of its steps - and those are data. The
// two layers collapse in both directions, and both were wrong here:
//
//   - the list branched on v5's `isLoading` (`isPending && isFetching`), which
//     is false for a first load React Query has paused - an offline browser, a
//     retry inside its backoff - so a whole fleet's run history read "no runs
//     yet", the first-run panel, on the strength of a request never sent.
//   - the detail page rendered the tail of a dead run as `pending`. The
//     controlplane fails a run fast: the steps after the one that broke are
//     written `skipped`, and a run that dies on its own requisite cycle is
//     recorded with *every* step still `pending`. Both used to reach an operator
//     as a queue about to move, so somebody sat watching a deploy that had
//     already stopped.
//
// The assertions are therefore about which reading rendered, never about a
// string being absent on its own: a component that throws renders as the empty
// string and satisfies every bare not.toContain below.

// Without this a seeded failure renders as the loading skeleton, because React
// Query optimistically resets a failed query to pending when an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const RUN_ID = 'r-1'

// Every destination either page links to - the two pages, the definition, a
// step's job, and the four stages of the FleetFlow panel on the list. The
// router resolves each `to` at render and an unknown one throws into the error
// boundary, which renders the empty string.
const DESTINATIONS = [
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/orchestrations/$orchestrationId',
  '/jobs',
  '/jobs/$jobId',
  '/automation/orchestrations',
  '/automation/schedules',
  '/documentation',
] as const

// `status` is widened to a string so a test can put a word on the wire that the
// generated union does not carry, which is what a newer controlplane does.
function step(name: string, status: string, over: Partial<StepResult> = {}): StepResult {
  return { name, status, returned: 0, total: 0, ...over } as StepResult
}

function run(
  status: OrchestrationRunStatus,
  steps: StepResult[],
  over: Partial<OrchestrationRun> = {},
): OrchestrationRun {
  return {
    id: RUN_ID,
    organisation_id: '00000000-0000-0000-0000-000000000000',
    orchestration_id: 'o-1',
    name: 'deploy-web',
    status,
    steps,
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:04:00Z',
    ...over,
  } as OrchestrationRun
}

interface Rendered {
  // The markup with its tags stripped, for reading the copy.
  text: string
  // The markup as it stands, for asserting on which pill a status wears: a
  // pill's word is identical in every colour, and the point of several of these
  // is the colour.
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
    history: createMemoryHistory({ initialEntries: [path.replace('$runId', RUN_ID)] }),
  })
  await router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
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
      .replace(/&#x2F;/g, '/')
      .replace(/\s+/g, ' '),
  }
}

// The four answers the detail read can give. `failed` is a real rejection
// carrying a 5xx, which is the controlplane answering badly; `missing` is the
// 404 it answers for a run id it does not hold, which is a different reading
// and used to render as the first.
type Detail = 'loading' | 'failed' | 'missing' | { run: OrchestrationRun }

async function detail(state: Detail): Promise<Rendered> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  // The definitions list is the neighbouring panel and is not what any of this
  // is about; seeded empty so it renders its own settled state.
  client.setQueryData(orchestrationKeys.all, [])

  if (state === 'failed') {
    await client.prefetchQuery({
      ...orchestrationRunQuery(RUN_ID),
      queryFn: () => Promise.reject(new ApiError(503, 'the controlplane is unreachable')),
    })
  } else if (state === 'missing') {
    await client.prefetchQuery({
      ...orchestrationRunQuery(RUN_ID),
      queryFn: () => Promise.reject(new ApiError(404, 'orchestration run not found')),
    })
  } else if (state !== 'loading') {
    client.setQueryData(orchestrationKeys.run(RUN_ID), state.run)
  }

  return await draw('/orchestration-runs/$runId', RunDetail, client)
}

async function list(runs: OrchestrationRun[] | 'loading'): Promise<Rendered> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  if (runs !== 'loading') client.setQueryData(orchestrationKeys.runs, runs)
  return await draw('/orchestration-runs', Runs, client)
}

// The three steps of the example every comment in this feature reaches for: the
// migration has to precede the restart, which is the whole reason an
// orchestration exists rather than two jobs.
const MIGRATE = 'migrate-db'
const RESTART = 'restart-web'
const SMOKE = 'smoke-test'

describe('a run that has already stopped', () => {
  // Fail-fast as the controlplane records it: the step that broke, and the one
  // after it turned from pending to skipped on the way out.
  const stopped = run('failed', [
    step(MIGRATE, 'succeeded', { returned: 4, total: 4, job_id: 'j-1' }),
    step(RESTART, 'failed', { returned: 6, total: 8, job_id: 'j-2' }),
    step(SMOKE, 'skipped'),
  ])

  it('says the abandoned step did not run, and why', async () => {
    const { text } = await detail({ run: stopped })

    expect(text).toContain('did not run')
    expect(text).toContain('the run stopped at a failed step')
    // The two readings that would strand an operator: a queue about to move,
    // or a step that quietly passed.
    expect(text).not.toContain('pending')
    expect(text).not.toContain('skipped')
  })

  // The other half, and the reason the assertion above is about which word
  // rendered: `pending` is a real reading and on a live run it is the right one.
  it('still says pending for a step whose turn is genuinely coming', async () => {
    const live = run('running', [
      step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
      step(RESTART, 'running', { returned: 2, total: 8 }),
      step(SMOKE, 'pending'),
    ])
    const { text } = await detail({ run: live })

    expect(text).toContain('pending')
    expect(text).toContain('running')
    expect(text).not.toContain('did not run')
  })

  // The two must never be the same page, which is the whole claim: the tail of
  // a dead run and the queue of a live one are opposite facts carried by the
  // same status word.
  it('reads differently from a run still in progress', async () => {
    const dead = await detail({ run: stopped })
    const live = await detail({
      run: run('running', [
        step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
        step(RESTART, 'running', { returned: 2, total: 8 }),
        step(SMOKE, 'pending'),
      ]),
    })

    expect(dead.text).not.toBe(live.text)
    expect(dead.text.includes('did not run') && dead.text.includes('pending')).toBe(false)
  })

  // A run that dies ordering its steps never writes a status to any of them, so
  // the wire says `pending` for every step of a run that is already `failed`.
  // This is the case that produced the bug report: five pending steps under a
  // dead run is a page an operator waits on.
  it('does not read as a queue when a requisite cycle stopped the run', async () => {
    const cycle = run('failed', [
      step(MIGRATE, 'pending'),
      step(RESTART, 'pending'),
      step(SMOKE, 'pending'),
    ])
    const { text } = await detail({ run: cycle })

    expect(text).not.toContain('pending')
    expect(text).toContain('did not run')
    // No step failed, so the reason is not a failed step - and inventing one
    // would send somebody looking for a step that never ran either.
    expect(text).toContain('the run ended before this step was reached')
    expect(text).not.toContain('the run stopped at a failed step')
  })

  // The header used to count the failed step and every abandoned one as
  // complete, so this run said "2/5 steps complete" - the sentence a healthy
  // run two steps in gives.
  it('does not describe a stopped run as partly complete', async () => {
    const { text } = await detail({ run: stopped })

    expect(text).toContain('1/3 steps succeeded')
    expect(text).toContain('1 failed')
    expect(text).toContain('1 never ran')
    expect(text).not.toContain('complete')
  })

  // A step still marked `running` under a run that has finished is not in
  // flight - it is a record with a hole in it, a controlplane that went away
  // mid-step. Reporting it as running is the same lie as reporting the tail as
  // pending: it describes work that may or may not have happened as work
  // happening now.
  it('does not report a step as in flight under a run that has ended', async () => {
    const { text } = await detail({
      run: run('failed', [step(RESTART, 'running', { returned: 2, total: 8 })]),
    })

    expect(text).toContain('no result')
    expect(text).toContain('the run ended without recording an outcome for this step')
    expect(text).not.toContain('running')
  })

  // A step with no targets has counts of zero over zero, which is the same
  // ratio a step every agent answered would print.
  it('does not report an unrun step as having heard from every agent', async () => {
    const { text } = await detail({ run: stopped })

    expect(text).toContain('6/8')
    expect(text).not.toContain('0/0')
  })
})

describe('the step sequence', () => {
  const ordered = run('succeeded', [
    step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
    step(RESTART, 'succeeded', { returned: 8, total: 8 }),
    step(SMOKE, 'succeeded', { returned: 1, total: 1 }),
  ])

  // The controlplane stores step results in declared order, and the page must
  // not re-sort them: an operator who reads the restart above the migration has
  // read the run backwards. It is also what keeps rows still under the poll.
  it('renders the steps in the order the run declares them', async () => {
    const { text, html } = await detail({ run: ordered })

    expect(text.indexOf(MIGRATE)).toBeLessThan(text.indexOf(RESTART))
    expect(text.indexOf(RESTART)).toBeLessThan(text.indexOf(SMOKE))
    // A real ordered list, not a stack of divs: the numbers on screen are
    // aria-hidden decoration, so this is the only thing carrying the sequence
    // to a screen reader.
    expect(html).toContain('<ol')
  })

  // "step 2 of 5" is the fact a screen-reader user needs and the visible rail
  // of numbers cannot give them.
  it('names each step by its position', async () => {
    const { text } = await detail({ run: ordered })

    expect(text).toContain(`step 1 of 3: ${MIGRATE}`)
    expect(text).toContain(`step 2 of 3: ${RESTART}`)
    expect(text).toContain(`step 3 of 3: ${SMOKE}`)
  })
})

describe('a status this console has never heard of', () => {
  // What a controlplane one release ahead of the console puts on the wire.
  const unknown = run('failed', [step(RESTART, 'cancelled', { returned: 1, total: 4 })])

  it('keeps the word and refuses to read it as an outcome', async () => {
    const { text, html } = await detail({ run: unknown })

    expect(text).toContain('cancelled')
    // `outline` is the one badge variant with no tint: it says "here is what I
    // was told, and I have no reading for it". The two readings it must not
    // borrow are a deliberate all-clear (`bg-success/10`) and badge.tsx's solid
    // `default` pill, which looks intentional and means nothing.
    expect(html).toContain('border-border')
    expect(html).not.toContain('bg-success/10')
    expect(html).not.toContain('text-primary-foreground')
    // Nor may it be quietly relabelled as one of the words the page derives or
    // recognises. Asserted against the pill's own position in the row - the
    // header states "0/1 steps succeeded" about the same run, which is true and
    // is a different sentence.
    expect(text).toContain('agents returned cancelled')
    expect(text).not.toContain('did not run')
    expect(text).not.toContain('agents returned succeeded')
  })
})

describe('a run page with no run to show', () => {
  it('says the request failed when the controlplane answered badly', async () => {
    const { text } = await detail('failed')

    expect(text).toContain('could not load this run')
    expect(text).toContain('the request to the controlplane failed')
    expect(text).not.toContain('run not found')
  })

  // The 404 is the controlplane answering, and what it answered is that there
  // is no such run. Reporting that as an outage sends an operator to check a
  // controlplane that is fine, on the evidence of a stale bookmark.
  it('says not found when the controlplane answered that there is no such run', async () => {
    const { text } = await detail('missing')

    expect(text).toContain('run not found')
    expect(text).not.toContain('could not load this run')
    expect(text).toContain('back to orchestration runs')
  })

  // DetailNotFound's default hint is the git source, and it is right for every
  // config object in the console - a profile or a module is gone because the
  // repo stopped declaring it. A run is execution history no repo has ever
  // mentioned, so the default sends somebody to read a konfig.hcl that cannot
  // answer. This is the bug the jobs page had one page over.
  it('never blames the git source for a run that is not there', async () => {
    const { text } = await detail('missing')

    expect(text).not.toContain('git source')
    expect(text).not.toContain('removed from the git')
  })

  // Neither dead end may be reached while the answer is still in flight.
  it('says neither while the request is still in flight', async () => {
    const { text } = await detail('loading')

    expect(text).toContain('loading run')
    expect(text).not.toContain('run not found')
    expect(text).not.toContain('could not load this run')
  })

  it('keeps the three readings distinct', async () => {
    const [loading, failed, missing] = [
      await detail('loading'),
      await detail('failed'),
      await detail('missing'),
    ]

    expect(new Set([loading.text, failed.text, missing.text]).size).toBe(3)
  })
})

describe('a run as it progresses', () => {
  const live = run('running', [
    step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
    step(RESTART, 'running', { returned: 2, total: 8 }),
    step(SMOKE, 'pending'),
  ])
  const done = run('succeeded', [
    step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
    step(RESTART, 'succeeded', { returned: 8, total: 8 }),
    step(SMOKE, 'succeeded', { returned: 1, total: 1 }),
  ])

  // The page polls until the run settles; a sighted operator is told so, and
  // the note goes away with the polling.
  it('says the page is live only while the run is', async () => {
    expect((await detail({ run: live })).text).toContain('updating live')
    expect((await detail({ run: done })).text).not.toContain('updating live')
  })

  // The live region exists in both states, because a node mounted only while
  // running would vanish at the very transition it is there to announce.
  it('keeps one status node whose words move with the run', async () => {
    const running = await detail({ run: live })
    const settled = await detail({ run: done })

    expect(running.html).toContain('role="status"')
    expect(running.text).toContain('run running, 1 of 3 steps succeeded')
    expect(settled.html).toContain('role="status"')
    expect(settled.text).toContain('run succeeded, 3 of 3 steps succeeded')
  })

  // The run id appears nowhere else on the page.
  it('offers the run id to copy', async () => {
    expect((await detail({ run: done })).text).toContain('copy id')
  })

  // One strip segment per step, in the same fill the step's own bar takes, so
  // the summary cannot disagree with the rows under it.
  it('draws the progression strip from the same readings as the rows', async () => {
    const stopped = run('failed', [
      step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
      step(RESTART, 'failed', { returned: 6, total: 8 }),
      step(SMOKE, 'skipped'),
    ])
    const { html } = await detail({ run: stopped })
    const strip = html.match(
      /<div aria-hidden="true" class="flex flex-wrap gap-1[^"]*">(.*?)<\/div>/,
    )

    expect(strip).not.toBeNull()
    const segments = strip![1]
    expect(segments.match(/<span/g)).toHaveLength(3)
    expect(segments).toContain('bg-success')
    expect(segments).toContain('bg-destructive')
    expect(segments).toContain('bg-muted-foreground/30')
  })
})

describe('the runs list', () => {
  const live = run('running', [
    step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
    step(RESTART, 'running', { returned: 2, total: 8 }),
  ])

  // "running" is data, and the one thing it must never be rendered as is the
  // request's own pending state.
  it('renders a running run rather than a skeleton', async () => {
    const { text } = await list([live])

    expect(text).toContain('running')
    expect(text).toContain('deploy-web')
    expect(text).not.toContain('loading runs')
  })

  it('announces the load once while the history is on its way', async () => {
    const { text } = await list('loading')

    expect(text).toContain('loading runs')
    // The empty panel is a claim about the fleet and this request has not been
    // answered yet.
    expect(text).not.toContain('no runs yet')
  })

  // The steps column said "<settled>/<total> complete" and counted the failed
  // step as settled, so a deploy that died on step two of three read the same
  // as one still walking through them.
  it('does not describe a failed run as complete in the list', async () => {
    const { text } = await list([
      run('failed', [
        step(MIGRATE, 'succeeded', { returned: 4, total: 4 }),
        step(RESTART, 'failed', { returned: 6, total: 8 }),
        step(SMOKE, 'skipped'),
      ]),
    ])

    expect(text).toContain('1/3 succeeded')
    expect(text).not.toContain('complete')
    expect(text).toContain('failed')
  })

  // A run recorded with no steps at all - the requisite-cycle case - has no
  // ratio to state, and "0/0 succeeded" reads as an instant clean finish.
  it('does not print a ratio of zero for a run that recorded no steps', async () => {
    const { text } = await list([run('failed', [])])

    expect(text).toContain('no steps recorded')
    expect(text).not.toContain('0/0')
  })
})
