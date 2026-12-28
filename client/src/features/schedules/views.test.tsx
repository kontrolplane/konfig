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

import type { Agent, Orchestration, Schedule } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { agentKeys } from '@/features/agents/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from './queries'
import { View as List } from './views/View'
import { View as Detail } from './views/Detail'

// The schedule pages, state by state.
//
// A schedule is the only object in konfig that acts with nobody watching, so
// every reading here is a claim about work that either is or is not happening
// and that nothing else on the screen will contradict. The cases below are the
// ones where two of those claims used to render as the same pixels: an
// unreachable controlplane and an empty timetable, a dangling orchestration id
// and an orchestration list that had not loaded, a kind the console cannot read
// and an ordinary function fan-out.
//
// Assertions are written as "these two states differ", not as "this string is
// absent", because a component that throws renders as the empty string inside
// the router's boundary and the empty string satisfies every bare not.toContain.

// Without this, React Query optimistically resets a failed query to pending the
// moment an observer mounts - it intends to retry - so a seeded error renders as
// the skeleton and every error assertion passes against grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const SCHEDULE_ID = 's-1'

const schedule = (fields: Partial<Schedule>): Schedule =>
  ({
    id: SCHEDULE_ID,
    name: 'nightly-converge',
    cron: '0 2 * * *',
    kind: 'run',
    target: { function: 'converge', selector: { requirements: [] } },
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
    ...fields,
  }) as Schedule

const orchestration = (id: string, name: string): Orchestration =>
  ({ id, name, steps: [], created_at: '', updated_at: '' }) as Orchestration

const agent = (id: string, facts: Record<string, string>): Agent =>
  ({ id, name: id, status: 'online', facts }) as Agent

// Every destination either page links to. The router resolves each `to` at
// render and an unknown one throws into the boundary, which renders the empty
// string and would quietly satisfy half the assertions below.
const DESTINATIONS = [
  '/automation',
  '/automation/schedules',
  '/schedules/$scheduleId',
  '/orchestrations/$orchestrationId',
  '/documentation',
] as const

// AuthProvider reads the signed-in account from a cookie at construction and
// there is no DOM here, so the smallest document that satisfies that read stands
// in: no cookie, so no account, which is the least privileged reading.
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

type Seed = {
  // Undefined leaves the query unseeded, which is what a first load looks like.
  schedules?: Schedule[] | 'failed'
  orchestrations?: Orchestration[] | 'failed'
  agents?: Agent[] | 'failed'
}

async function render(
  path: '/automation/schedules' | `/schedules/${string}`,
  component: typeof List,
  seed: Seed,
): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  const seeds: [readonly unknown[], Seed[keyof Seed]][] = [
    [scheduleKeys.all, seed.schedules],
    [orchestrationKeys.all, seed.orchestrations],
    [agentKeys.all, seed.agents],
  ]
  for (const [key, value] of seeds) {
    if (value === undefined) continue
    if (value === 'failed') {
      // A real rejection rather than a hand-built error state, so the cache
      // lands exactly where an unreachable controlplane leaves it.
      await client.prefetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    } else {
      client.setQueryData(key, value)
    }
  }

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const pagePath = path.startsWith('/schedules')
    ? '/schedules/$scheduleId'
    : '/automation/schedules'
  const pageRoute = createRoute({ getParentRoute: () => appRoute, path: pagePath, component })
  const others = DESTINATIONS.filter((to) => to !== pagePath).map((to) =>
    createRoute({ getParentRoute: () => appRoute, path: to }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([appRoute.addChildren([pageRoute, ...others])]),
    history: createMemoryHistory({ initialEntries: [path] }),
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

  // A thrown render is the empty string, and the empty string contains none of
  // the sentences any of these tests is about.
  expect(markup.length).toBeGreaterThan(200)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&middot;|&#xB7;/g, '·')
    .replace(/\s+/g, ' ')
}

const list = (seed: Seed) => render('/automation/schedules', List, seed)
const detail = (seed: Seed) => render(`/schedules/${SCHEDULE_ID}`, Detail, seed)

describe('the schedules list', () => {
  // features/list-failure.test.tsx owns the error-versus-empty pair for this
  // page; what is left to pin here is that the first load is a third reading and
  // not a softer version of either. The page branched on v5's `isLoading`, which
  // is `isPending && isFetching` - false for a first load that is not in flight,
  // so an offline browser or a retry inside its backoff walked past the skeleton
  // and rendered "no schedules yet" at an operator whose timetable is fine.
  it('shows neither the first-run panel nor an error while the first load is in flight', async () => {
    const pending = await list({})

    expect(pending).toContain('loading schedules')
    expect(pending).not.toContain('no schedules yet')
    expect(pending).not.toContain('could not be loaded')
  })

  it('keeps the four readings distinct', async () => {
    const pending = await list({})
    const failed = await list({ schedules: 'failed', orchestrations: [] })
    const empty = await list({ schedules: [], orchestrations: [] })
    const loaded = await list({ schedules: [schedule({})], orchestrations: [] })

    const readings = [pending, failed, empty, loaded]
    expect(new Set(readings).size).toBe(4)
    expect(loaded).toContain('nightly-converge')
    expect(loaded).not.toContain('loading schedules')
    expect(loaded).not.toContain('no schedules yet')
  })

  // The row says what the expression means and whose clock it means it on. The
  // cron is matched against the controlplane host's local time and that zone is
  // not on the wire, so "at 02:00" alone is read as the reader's own 02:00 - and
  // the two are routinely hours apart on a console whose whole job is knowing
  // when something happens.
  it('names the clock beside a time, and leaves a rate alone', async () => {
    const clock = await list({ schedules: [schedule({ cron: '0 2 * * *' })], orchestrations: [] })
    expect(clock).toContain('every day at 02:00')
    expect(clock).toContain('controlplane time')
    // The expression stays beside the sentence: it is what an operator diffs
    // against konfig.hcl.
    expect(clock).toContain('0 2 * * *')

    const rate = await list({ schedules: [schedule({ cron: '*/15 * * * *' })], orchestrations: [] })
    expect(rate).toContain('every 15 minutes')
    expect(rate).not.toContain('controlplane time')
  })

  // An expression the controlplane accepts and no calendar satisfies. `0 0 30 2
  // *` syncs cleanly and the sweep walks past it every thirty seconds forever,
  // and this row is the only place in the console it can be noticed.
  it('marks a schedule that can never fire', async () => {
    const never = await list({ schedules: [schedule({ cron: '0 0 30 2 *' })], orchestrations: [] })
    const fires = await list({ schedules: [schedule({ cron: '0 0 1 * *' })], orchestrations: [] })

    expect(never).toContain('never fires: february has no 30th day')
    expect(fires).not.toContain('never fires')
  })

  // An unrecognised kind used to fall into the function branch and be labelled
  // "function", which is the console putting its own word on an automation that
  // - per the controlplane's two-case switch - fires nothing at all.
  it('does not label an unknown kind as a function', async () => {
    const odd = await list({
      schedules: [schedule({ kind: 'canary', target: { function: 'converge' } })],
      orchestrations: [],
    })
    const run = await list({ schedules: [schedule({ kind: 'run' })], orchestrations: [] })

    expect(run).toContain('function')
    expect(odd).toContain('canary')
    expect(odd).toContain('does not know')
    // The salvaged function name is still shown - it is the only clue about what
    // was intended - but it is no longer presented as a fan-out.
    expect(odd).toContain('converge')
    expect(odd).not.toMatch(/\bfunction\b/)
  })
})

describe('the schedules list, in words', () => {
  // The orchestrations tab next door says "never run" for the same fact; an em
  // dash here announced as nothing and read as a value the row did not hold.
  it('says a schedule has never run rather than drawing a dash', async () => {
    const never = await list({ schedules: [schedule({})], orchestrations: [] })
    const ran = await list({
      schedules: [schedule({ last_run_at: '2026-08-02T02:00:00Z' })],
      orchestrations: [],
    })

    expect(never).toContain('never run')
    expect(ran).not.toContain('never run')
  })

  // The controlplane sends the next run as an instant computed on its own
  // clock, so the list can count down to it in the reader's terms. Rendered as
  // a future ("in 8h"), not through relativeTime, which reads anything ahead as
  // skew and would say "just now" about a run eight hours away.
  it('counts down to the next run the controlplane computed', async () => {
    const eightHours = new Date(Date.now() + 8 * 3_600_000 + 60_000).toISOString()
    const upcoming = await list({
      schedules: [schedule({ next_run_at: eightHours })],
      orchestrations: [],
    })
    expect(upcoming).toContain('next run')
    expect(upcoming).toContain('in 8h')
    expect(upcoming).not.toContain('just now')
  })

  // An absent next_run_at has two causes. An expression no calendar satisfies is
  // "never", and the console can see that for itself; a controlplane older than
  // the field sends no next run for anything, and calling a nightly schedule
  // "never" there would be the console inventing a fault.
  it('says never only for an expression that cannot fire, and unknown otherwise', async () => {
    const impossible = await list({
      schedules: [schedule({ cron: '0 0 30 2 *' })],
      orchestrations: [],
    })
    const olderControlplane = await list({
      schedules: [schedule({ cron: '0 3 * * *' })],
      orchestrations: [],
    })

    // the next-run cell sits just before the last-run cell's "never run"
    expect(impossible).toMatch(/\bnever never run\b/)
    expect(olderControlplane).toMatch(/\bunknown never run\b/)
    expect(olderControlplane).not.toMatch(/\bnever never run\b/)
  })

  // A schedule that names no target fires nothing, and says so in the reactor
  // list's words instead of a dash.
  it('names a missing target per kind', async () => {
    const noFunction = await list({
      schedules: [schedule({ target: { function: '' } })],
      orchestrations: [],
    })
    const noOrchestration = await list({
      schedules: [schedule({ kind: 'orchestration', target: {} })],
      orchestrations: [],
    })

    expect(noFunction).toContain('no function set')
    expect(noOrchestration).toContain('no orchestration set')
  })
})

describe('a schedule detail page', () => {
  // The three dead ends, which the page used to reach in the wrong order. A
  // failed schedules request leaves `schedule` undefined for exactly the same
  // reason a deleted schedule does, so a page branching on `!schedule` first
  // sent an operator to a git repo that still declares the thing they are
  // looking at.
  it('separates a failed request from a schedule that is genuinely gone', async () => {
    const failed = await detail({ schedules: 'failed', orchestrations: [], agents: [] })
    const gone = await detail({ schedules: [], orchestrations: [], agents: [] })

    expect(failed).toContain('could not load this schedule')
    expect(failed).toContain('the request to the controlplane failed')
    expect(failed).not.toContain('schedule not found')
    expect(failed).not.toContain('git source')

    expect(gone).toContain('schedule not found')
    expect(gone).toContain('removed from the git source')
    expect(gone).not.toContain('could not load this schedule')
  })

  it('reaches neither dead end while the request is still in flight', async () => {
    const pending = await detail({ orchestrations: [], agents: [] })

    expect(pending).toContain('loading schedule')
    expect(pending).not.toContain('schedule not found')
    expect(pending).not.toContain('could not load this schedule')
  })

  // A page that swaps itself for a bare skeleton takes its back link with it,
  // and an operator who cannot read the page also cannot leave it. Both dead
  // ends have to offer the way out too - each of those cards replaces the whole
  // page, chrome included.
  it('keeps a way out of the loading page and of both dead ends', async () => {
    expect(await detail({ orchestrations: [], agents: [] })).toContain('schedules')
    expect(await detail({ schedules: 'failed', orchestrations: [], agents: [] })).toContain(
      'back to schedules',
    )
    expect(await detail({ schedules: [], orchestrations: [], agents: [] })).toContain(
      'back to schedules',
    )
  })

  // The orchestration name is a second query, so the same blank id has three
  // meanings and only one of them is an instruction. "no longer declared" sends
  // an operator to edit konfig.hcl, and it is a lie while the orchestrations are
  // in flight and a lie again when their request failed.
  it('separates a dangling orchestration id from one that has not loaded', async () => {
    const target = { orchestration_id: 'o-1' }
    const seed = { schedules: [schedule({ kind: 'orchestration', target })], agents: [] }

    const known = await detail({
      ...seed,
      orchestrations: [orchestration('o-1', 'rolling-restart')],
    })
    const dangling = await detail({ ...seed, orchestrations: [] })
    const loading = await detail({ ...seed })
    const failed = await detail({ ...seed, orchestrations: 'failed' })

    expect(known).toContain('rolling-restart')
    expect(known).not.toContain('no orchestration with this id')

    expect(dangling).toContain('no orchestration with this id is declared in the git source')

    expect(loading).toContain('still loading')
    expect(loading).not.toContain('no orchestration with this id')

    expect(failed).toContain('could not be loaded')
    expect(failed).not.toContain('no orchestration with this id')
    // Only the name is missing, so asking again for it is offered in place.
    expect(failed).toContain('retry')
    expect(dangling).not.toContain('retry')

    // And all four are different pages, so none of them is quietly rendering
    // another one's reading.
    expect(new Set([known, dangling, loading, failed]).size).toBe(4)
  })

  // Zero matched agents and an unknown matched count are different facts, and
  // the second one must never be drawn as the first: a silent gap where the
  // count goes reads as "matches everything", which is the riskiest thing to
  // assume about a schedule that fires on its own.
  it('separates an unknown fleet from a fleet that matches nothing', async () => {
    const selector = { requirements: [{ fact: 'role', operator: 'equals' as const, value: 'web' }] }
    const seed = {
      schedules: [schedule({ kind: 'run', target: { function: 'converge', selector } })],
      orchestrations: [],
    }

    const matching = await detail({ ...seed, agents: [agent('a-1', { role: 'web' })] })
    const noMatch = await detail({ ...seed, agents: [agent('a-1', { role: 'db' })] })
    const emptyFleet = await detail({ ...seed, agents: [] })
    const unknown = await detail({ ...seed, agents: 'failed' })

    expect(matching).not.toContain('runs on nothing')
    expect(noMatch).toContain('no agent matches, so each firing runs on nothing')

    // The same zero, a different cause. An empty fleet makes every selector
    // match nothing, and sending an operator to fix a selector that is fine is
    // the error-versus-empty mistake one panel down.
    expect(emptyFleet).toContain('no agents are enrolled, so each firing runs on nothing')
    expect(emptyFleet).not.toContain('no agent matches,')

    expect(unknown).toContain('could not load the fleet')
    expect(unknown).not.toContain('runs on nothing')
  })

  // The zone note and the daylight-saving consequence of it, on the page where
  // an operator forms a plan. Only for the expressions the transitions can move:
  // a rate is the same interval in every zone and on every day, and telling its
  // owner about DST is how the warning stops being read by the people who need
  // it.
  it('explains the clock for a wall-clock schedule and not for a rate', async () => {
    const clock = await detail({
      schedules: [schedule({ cron: '0 2 * * *' })],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })
    const rate = await detail({
      schedules: [schedule({ cron: '*/15 * * * *' })],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })

    expect(clock).toContain('controlplane time')
    expect(clock).toContain('daylight saving')
    expect(rate).not.toContain('daylight saving')
    expect(rate).not.toContain('controlplane time')
  })

  it('says on the page when an expression can never fire', async () => {
    const never = await detail({
      schedules: [schedule({ cron: '0 0 30 2 *' })],
      orchestrations: [],
      agents: [],
    })

    expect(never).toContain('this expression never fires: february has no 30th day')
  })

  // A kind neither the console nor the controlplane's switch handles. Drawing
  // the run-shaped target card and the agents panel for it would be the page
  // asserting a fan-out that does not happen.
  it('draws no target shape for a kind it cannot read', async () => {
    const odd = await detail({
      schedules: [schedule({ kind: 'canary' })],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })
    const run = await detail({
      schedules: [schedule({ kind: 'run' })],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })

    expect(odd).toContain('does not know')
    expect(odd).toContain('nothing this console can read')
    expect(odd).not.toContain('on the agents it matches')
    expect(run).toContain('on the agents it matches')
    expect(new Set([odd, run]).size).toBe(2)
  })

  // An empty args object is a fact about the declaration; a missing tile is not.
  // On a grid of equal tiles a section that disappears also reflows the two
  // beside it, so a run schedule always draws the tile and says which of the two
  // it is.
  it('says a run schedule has no args rather than dropping the panel', async () => {
    const none = await detail({
      schedules: [schedule({})],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })
    const some = await detail({
      schedules: [schedule({ target: { function: 'command', args: { cmd: 'uptime' } } })],
      orchestrations: [],
      agents: [agent('a-1', {})],
    })

    expect(none).toContain('no args: the function runs with its declared defaults')
    expect(some).toContain('uptime')
    expect(some).not.toContain('no args:')
  })
})
