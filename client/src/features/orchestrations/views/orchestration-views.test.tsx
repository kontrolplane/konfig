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

import type { Agent, Orchestration, OrchestrationRun, Schedule, Step } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { agentKeys } from '@/features/agents/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { View as List } from './View'
import { View as Detail } from './Detail'

// An orchestration is the one object in konfig whose *order* is its content:
// "migrate the database, then rolling-restart the web tier". Almost everything
// worth asserting on these two pages follows from that.
//
//   - the sequence has to be an ordered structure, not a stack of divs. An
//     operator reading the web-tier restart before the migration has read the
//     run backwards, and that is the failure the ordering exists to prevent.
//   - a step's kind comes off the wire as a Go string. A step this console does
//     not understand, drawn as though it were a converge, is a lie about what is
//     about to happen to production.
//   - a step's blast radius is a selector, and an empty selector is every agent
//     in the organisation. For something that restarts a tier, that is the one
//     reading that must not look like an ordinary narrowing rule.
//   - the pages read four queries between them, so partial failure is normal.
//     A failed runs query must not turn into "this has never run", which is a
//     real state and usually why the page was opened.
//
// features/list-failure.test.tsx owns the list page's error-versus-empty
// contract; this file does not repeat it.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without retryOnMount off
// every seeded failure below renders as a skeleton and the error assertions pass
// against grey bars. The same trap features/list-failure.test.tsx documents.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const ORCHESTRATION_ID = 'o-1'

// Every destination either page links to. The router resolves each `to` at
// render and an unknown one throws into the boundary, which renders as an empty
// string and would satisfy every `not.toContain` below without a page.
const DESTINATIONS = [
  '/automation/orchestrations',
  '/orchestrations/$orchestrationId',
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/schedules/$scheduleId',
  '/documentation',
] as const

function step(overrides: Partial<Step> = {}): Step {
  return {
    name: 'migrate-db',
    function: 'command',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'db' }] },
    ...overrides,
  }
}

function orchestration(steps: Step[]): Orchestration {
  return {
    id: ORCHESTRATION_ID,
    name: 'nightly-deploy',
    steps,
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-02T00:00:00Z',
  }
}

function run(overrides: Partial<OrchestrationRun> = {}): OrchestrationRun {
  return {
    id: 'r-1',
    orchestration_id: ORCHESTRATION_ID,
    name: 'nightly-deploy',
    status: 'succeeded',
    steps: [],
    created_at: '2026-08-03T00:00:00Z',
    updated_at: '2026-08-03T00:00:00Z',
    ...overrides,
  }
}

// The facts are the whole point of this agent: every selector under test is
// written against them, so `agentsMatching` has something real to answer with.
const AGENT: Agent = {
  id: 'a-1',
  name: 'web-01',
  status: 'online',
  last_seen: '2026-08-03T00:00:00Z',
  organisation_id: '00000000-0000-0000-0000-000000000000',
  facts: { role: 'db' },
}

async function raw(
  page: 'list' | 'detail',
  seed: (client: QueryClient) => Promise<void> | void,
): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  await seed(client)

  const path = page === 'list' ? '/automation/orchestrations' : '/orchestrations/$orchestrationId'
  const component = page === 'list' ? List : Detail

  const rootRoute = createRootRoute()
  const others = DESTINATIONS.filter((destination) => destination !== path).map((destination) =>
    createRoute({ getParentRoute: () => rootRoute, path: destination }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path, component }),
      ...others,
    ]),
    history: createMemoryHistory({
      initialEntries: [page === 'list' ? path : `/orchestrations/${ORCHESTRATION_ID}`],
    }),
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
  // an empty string contains neither reading of anything below.
  expect(markup.length).toBeGreaterThan(400)
  return markup
}

async function body(
  page: 'list' | 'detail',
  seed: (client: QueryClient) => Promise<void> | void,
): Promise<string> {
  const markup = await raw(page, seed)
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

// Everything the detail page reads, so a test names only the one thing it is
// about. The fleet and the schedules are seeded present-and-empty rather than
// left pending, because a pending neighbour renders a skeleton where the fact
// under test would be.
function seedDetail(
  steps: Step[],
  extra: { runs?: OrchestrationRun[]; agents?: Agent[]; schedules?: Schedule[] } = {},
) {
  return (client: QueryClient) => {
    client.setQueryData(orchestrationKeys.all, [orchestration(steps)])
    client.setQueryData(orchestrationKeys.runs, extra.runs ?? [])
    client.setQueryData(scheduleKeys.all, extra.schedules ?? [])
    client.setQueryData(agentKeys.all, extra.agents ?? [AGENT])
  }
}

const THREE_STEPS = [
  step({ name: 'migrate-db' }),
  step({ name: 'restart-web', require: ['migrate-db'] }),
  step({ name: 'warm-cache', require: ['restart-web'] }),
]

describe('the step sequence is conveyed as an order', () => {
  it('renders the steps as an ordered list and not as a stack of divs', async () => {
    const markup = await raw('detail', seedDetail(THREE_STEPS))

    // The element, and the explicit role: Tailwind's preflight sets
    // list-style:none on every ol and Safari drops list semantics from a list
    // styled that way, so the markup carrying the whole sequence stopped being
    // a list on the one browser that does it.
    expect(markup).toContain('<ol')
    expect(markup).toContain('role="list"')
    expect(markup).toContain('aria-label="steps, in the order they run"')
  })

  it('states each step’s position, so "step 2 of 3" does not depend on seeing the rail', async () => {
    const text = await body('detail', seedDetail(THREE_STEPS))

    expect(text).toContain('step 1 of 3')
    expect(text).toContain('step 2 of 3')
    expect(text).toContain('step 3 of 3')
  })

  it('keeps the declared order, which is the order the controlplane runs them in', async () => {
    const text = await body('detail', seedDetail(THREE_STEPS))

    // Positions rather than presence: three names in the wrong order all pass a
    // toContain each, and reversing a rolling restart and the migration it
    // depends on is the exact failure the ordering exists to prevent.
    const first = text.indexOf('migrate-db')
    const second = text.indexOf('restart-web')
    const third = text.indexOf('warm-cache')

    expect(first).toBeGreaterThan(-1)
    expect(second).toBeGreaterThan(first)
    expect(third).toBeGreaterThan(second)
  })

  it('names a gate on a step that runs later, which can never be satisfied', async () => {
    // `require` is documented against *earlier* steps. A gate on a later one
    // parses, syncs, and then skips the step on every run forever with nothing
    // failing anywhere to notice.
    const text = await body(
      'detail',
      seedDetail([
        step({ name: 'restart-web', require: ['warm-cache'] }),
        step({ name: 'warm-cache' }),
      ]),
    )

    expect(text).toContain('runs after this step')
    expect(text).toContain('skipped on every run')
  })

  it('names a gate on a step that does not exist at all', async () => {
    const text = await body(
      'detail',
      seedDetail([step({ name: 'restart-web', require: ['migrate-db'] })]),
    )

    expect(text).toContain('declares no step named migrate-db')
  })

  it('keeps the order in the list page’s steps column too', async () => {
    const markup = await raw('list', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration(THREE_STEPS)])
      client.setQueryData(orchestrationKeys.runs, [])
    })

    expect(markup).toContain('<ol')
    const text = markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(text.indexOf('restart-web')).toBeGreaterThan(text.indexOf('migrate-db'))
  })
})

describe('a step this console does not understand', () => {
  it('does not read as a function it does understand', async () => {
    const unknown = await body('detail', seedDetail([step({ function: 'quantum-migrate' })]))

    // The word itself reaches the operator - it is the only clue to what will
    // run - and the console says plainly that it cannot read it.
    expect(unknown).toContain('quantum-migrate')
    expect(unknown).toContain('does not know a "quantum-migrate" function')

    // And the reading is genuinely different from a function it does know,
    // rather than a sentence that is merely absent: a component that throws
    // renders as nothing and satisfies every not.toContain.
    const known = await body('detail', seedDetail([step({ function: 'converge' })]))
    expect(known).toContain('converge')
    expect(known).not.toContain('does not know a')
    expect(known).not.toBe(unknown)
  })

  it('does not read a step with no function at all as a dispatchable one', async () => {
    const text = await body('detail', seedDetail([step({ function: '' })]))

    expect(text).toContain('no function set')
    expect(text).toContain('nothing for the controlplane to dispatch')
  })

  it('does not read a health gate it cannot name as one it can', async () => {
    const unknown = await body(
      'detail',
      seedDetail([step({ batch: '25%', wait: { for: 'quorum' } })]),
    )
    expect(unknown).toContain('quorum')
    expect(unknown).toContain('does not know a "quorum" health gate')

    const known = await body(
      'detail',
      seedDetail([step({ batch: '25%', wait: { for: 'converged' } })]),
    )
    expect(known).toContain('converged')
    expect(known).not.toContain('does not know a')
  })
})

describe('a step’s blast radius', () => {
  it('says "every agent" for an empty selector rather than showing it as an ordinary rule', async () => {
    const wide = await body('detail', seedDetail([step({ selector: { requirements: [] } })]))

    expect(wide).toContain('every agent')

    // A narrowed selector reads as the rule it is, and does not borrow the
    // widest reading there is.
    const narrow = await body('detail', seedDetail([step()]))
    expect(narrow).toContain('role equals db')
    expect(narrow).not.toContain('every agent')
  })

  it('spells out that an absent requirement value is the empty string, not any value', async () => {
    const text = await body(
      'detail',
      seedDetail([step({ selector: { requirements: [{ fact: 'env', operator: 'not_equals' }] } })]),
    )

    expect(text).toContain('carries no value')
    expect(text).toContain('empty string')
  })

  it('does not leave a batched step with no health gate reading as a safe rollout', async () => {
    const text = await body('detail', seedDetail([step({ batch: '25%' })]))

    expect(text).toContain('rollout')
    expect(text).toContain('25% at a time')
    expect(text).toContain('as soon as this one returns')
  })

  it('says "all at once" for a step with no batch, rather than showing nothing', async () => {
    const text = await body('detail', seedDetail([step()]))

    expect(text).toContain('all at once')
  })

  it('separates a fleet it could not read from a step that matches nothing', async () => {
    const matchesNothing = await body('detail', seedDetail([step()], { agents: [] }))
    expect(matchesNothing).toContain('0 agents')
    expect(matchesNothing).not.toContain('fleet unavailable')

    const unreadable = await body('detail', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
      client.setQueryData(orchestrationKeys.runs, [])
      client.setQueryData(scheduleKeys.all, [])
      return client.prefetchQuery({
        queryKey: agentKeys.all,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    })
    expect(unreadable).toContain('fleet unavailable')
    expect(unreadable).not.toContain('0 agents')
  })
})

describe('a failed neighbouring query does not become a fact about the orchestration', () => {
  const seedRunsFailed = (client: QueryClient) => {
    client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
    client.setQueryData(scheduleKeys.all, [])
    client.setQueryData(agentKeys.all, [AGENT])
    return client.prefetchQuery({
      queryKey: orchestrationKeys.runs,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  }

  it('does not report a detail page as never run when the run history failed', async () => {
    const failed = await body('detail', seedRunsFailed)

    expect(failed).toContain('run history could not be loaded')
    expect(failed).not.toContain('has not run yet')
    // A panel-sized failure with a way out, rather than the page-sized
    // DetailError card it used to borrow with no retry at all.
    expect(failed).toContain('retry')

    // The other half, and the reason the assertion above is about which state
    // rendered: "has not run yet" is genuinely reachable and is the right answer
    // for an orchestration nobody has triggered.
    const empty = await body('detail', seedDetail([step()]))
    expect(empty).toContain('has not run yet')
    expect(empty).not.toContain('could not be loaded')
    expect(empty).not.toContain('retry')
    expect(empty).not.toBe(failed)
  })

  it('does not report a list row as never run when the run history failed', async () => {
    const failed = await body('list', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
      return client.prefetchQuery({
        queryKey: orchestrationKeys.runs,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    })

    expect(failed).toContain('run history unavailable')
    expect(failed).not.toContain('never run')

    const never = await body('list', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
      client.setQueryData(orchestrationKeys.runs, [])
    })
    expect(never).toContain('never run')
    expect(never).not.toContain('run history unavailable')

    const ran = await body('list', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
      client.setQueryData(orchestrationKeys.runs, [run()])
    })
    expect(ran).toContain('succeeded')
    expect(ran).not.toContain('never run')
    expect(ran).not.toContain('run history unavailable')
  })

  it('does not report an orchestration as manual when the schedules failed', async () => {
    const failed = await body('detail', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([step()])])
      client.setQueryData(orchestrationKeys.runs, [])
      client.setQueryData(agentKeys.all, [AGENT])
      return client.prefetchQuery({
        queryKey: scheduleKeys.all,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    })

    expect(failed).toContain('schedules could not be loaded')
    expect(failed).not.toContain('no schedule fires this')
    expect(failed).toContain('retry')

    const manual = await body('detail', seedDetail([step()]))
    expect(manual).toContain('no schedule fires this')
    expect(manual).not.toBe(failed)
  })
})

describe('the detail page’s three empty-handed states are distinct', () => {
  // Loading, gone, and unreachable all leave the page with no orchestration on
  // it, and they send an operator to three different places. Collapsing the last
  // two is the bug: "it may have been removed from the git source" is a lie when
  // the truth is that the controlplane did not answer, and it sends the operator
  // to a konfig.hcl that is fine.
  const loading = () => body('detail', () => {})

  const notFound = () =>
    body('detail', (client) => {
      client.setQueryData(orchestrationKeys.all, [])
      client.setQueryData(orchestrationKeys.runs, [])
      client.setQueryData(scheduleKeys.all, [])
      client.setQueryData(agentKeys.all, [])
    })

  const unreachable = () =>
    body('detail', (client) =>
      client.prefetchQuery({
        queryKey: orchestrationKeys.all,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      }),
    )

  it('keeps its chrome and says what it is loading', async () => {
    const text = await loading()

    expect(text).toContain('loading orchestration')
    // The back link stays: a page that swaps itself for a bare skeleton takes
    // the way out with it.
    expect(text).toContain('orchestrations')
    expect(text).not.toContain('not found')
    expect(text).not.toContain('could not load')
  })

  it('sends a genuinely missing orchestration to the git source', async () => {
    const text = await notFound()

    expect(text).toContain('orchestration not found')
    expect(text).toContain('removed from the git source')
    expect(text).not.toContain('could not load')
  })

  it('sends a failed fetch to the controlplane, not to the git source', async () => {
    const text = await unreachable()

    expect(text).toContain('could not load this orchestration')
    expect(text).toContain('the request to the controlplane failed')
    expect(text).not.toContain('removed from the git source')
    expect(text).not.toContain('not found')
  })

  it('never renders two of the three at once', async () => {
    const [a, b, c] = await Promise.all([loading(), notFound(), unreachable()])

    expect(a).not.toBe(b)
    expect(b).not.toBe(c)
    expect(a).not.toBe(c)
  })
})

describe('an orchestration that declares nothing to run', () => {
  it('says so on the detail page rather than rendering an empty rail', async () => {
    const text = await body('detail', seedDetail([]))

    expect(text).toContain('declares no steps')
  })

  it('says so in the list’s steps column rather than leaving a blank cell', async () => {
    const text = await body('list', (client) => {
      client.setQueryData(orchestrationKeys.all, [orchestration([])])
      client.setQueryData(orchestrationKeys.runs, [])
    })

    expect(text).toContain('no steps declared')
  })
})
