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

import type { Agent, GitSource, OrchestrationRun, Schedule } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { View } from './views/View'

// The dashboard is a roll-up of six independent reads, which makes it the
// hardest §1 surface in the console: partial failure is the normal case here,
// not the exception. One panel's query can fail while five answer, and the
// failure mode is not a crash - it is a page that reports a healthy fleet
// because it has not finished asking. "0 agents", "no drift", "no runs yet" and
// an empty converge band are all reassuring sentences, and every one of them
// was reachable from a request that was still in flight or had failed outright.
//
// So this file is a table over panels rather than a test per panel: for each
// one, its own query fails while the rest answer, and the assertions are that
// the panel reports the failure, that its neighbours do not, and that the
// reassuring reading it would otherwise have shown is gone. The last of those
// is the one that matters - a page that simply omitted the panel would satisfy
// "names the controlplane" and still leave an operator reading a clean
// dashboard.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off, every seeded failure below renders as a loading skeleton and every error
// assertion passes against grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// The latest-state key is built by the agents factory rather than spelled out,
// for the reason features/query-keys.test.ts exists: a hand-built key compiles,
// renders, and silently watches a query nobody writes to.
const LATEST_STATE = [...agentKeys.all, 'latest-state'] as const

// `facts` is taken as a Record rather than written inline for a typing reason
// worth stating: an inline `{ os: 'linux' }` is not comparable to the
// generated `facts?: { [key: string]: string }`, so the cast that stands in for
// the fields this fixture does not need (organisation_id) stops compiling.
const FACTS: Record<string, string> = { os: 'linux', arch: 'arm64' }

function host(name: string, convergedSha: string): Agent {
  return {
    id: `a-${name}`,
    name,
    status: 'online',
    last_seen: '2026-08-26T08:00:00Z',
    facts: FACTS,
    converged_sha: convergedSha,
  } as Agent
}

// Two hosts, both current against the source below, and one of them with a
// failed converge. Every number on the page is therefore a real number in the
// "answered" world: 2 agents, 1 converge failure, 0 behind config over 2 hosts
// reporting a commit - so an em dash or a missing banner in a failure world is
// unambiguously the state changing rather than the fixture being empty.
const AGENTS: Agent[] = [host('web-01', 'abc123'), host('db-01', 'abc123')]
const STATE_TASKS = [{ agent_id: 'a-web-01', status: 'failed' }]
const SOURCE = { id: 'gs-1', repo: 'org/config', branch: 'main', last_sha: 'abc123' } as GitSource
const RUNS = [
  { id: 'r-1', name: 'nightly-bake', status: 'succeeded', created_at: '2026-08-26T07:00:00Z' },
] as OrchestrationRun[]
const SCHEDULES = [
  { id: 's-1', name: 'weekly-patch', cron: '0 3 * * 0', kind: 'orchestration' },
] as Schedule[]

// What each read answers with, in the two worlds a seeded query can be in. A
// failing key is prefetched with a rejecting queryFn instead, so the cache lands
// exactly where an unreachable controlplane leaves it rather than in a
// hand-assembled lookalike.
const SEEDS: { key: readonly unknown[]; answered: unknown; empty: unknown }[] = [
  { key: agentKeys.all, answered: AGENTS, empty: [] },
  { key: LATEST_STATE, answered: STATE_TASKS, empty: [] },
  // A 404 from /git-source is a normal state the query maps to null, which is
  // this read's "empty": no source configured, nothing to compare a commit
  // against.
  { key: fileKeys.gitSource, answered: SOURCE, empty: null },
  { key: orchestrationKeys.runs, answered: RUNS, empty: [] },
  { key: scheduleKeys.all, answered: SCHEDULES, empty: [] },
]

// Every destination the page links to. The router resolves each `to` at render;
// registering them all keeps a missing route from throwing into the boundary,
// which renders an empty string and would quietly satisfy every `not.toContain`
// below.
const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/patch',
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/automation/schedules',
  '/events',
  // The first-run panel's next action: where the agent token lives.
  '/access/organisation',
] as const

const same = (left: readonly unknown[], right: readonly unknown[]) =>
  left.join('/') === right.join('/')

interface Case {
  // The one read that fails. Everything else answers.
  failing?: readonly unknown[]
  // The reads that answer with nothing. Panels are seeded a populated answer by
  // default, because an empty neighbour is indistinguishable from a panel that
  // did not render at all.
  empty?: readonly (readonly unknown[])[]
  // Nothing seeded: every query is on its first load, which is the state the
  // page used to have no reading for.
  pending?: boolean
}

async function render({ failing, empty = [], pending = false }: Case = {}): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (!pending) {
    for (const seed of SEEDS) {
      if (failing && same(seed.key, failing)) continue
      const blank = empty.some((key) => same(seed.key, key))
      client.setQueryData(seed.key, blank ? seed.empty : seed.answered)
    }
  }

  if (failing) {
    await client.prefetchQuery({
      queryKey: failing,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  }

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: View }),
      ...DESTINATIONS.map((path) => createRoute({ getParentRoute: () => rootRoute, path })),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A thrown render becomes an empty string inside the router's boundary, and an
  // empty string contains none of the copy below - so it would pass half of
  // every assertion without rendering a page at all.
  expect(markup.length).toBeGreaterThan(1000)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
}

// A stat tile's value, which is the first token after its label: Stat renders
// the label, then the icon (which carries no text), then the number. Asserted
// against the tile rather than the page because a zero from any of the other
// three tiles - or from a donut legend - would satisfy it otherwise.
function tileValue(body: string, label: string): string {
  const at = body.indexOf(label)
  expect(at, `no tile labelled ${label}`).toBeGreaterThan(-1)
  return body
    .slice(at + label.length)
    .trim()
    .split(' ')[0]
}

interface Panel {
  // The panel's name, which is also the name in the test output.
  name: string
  // The query whose failure this panel owns.
  failing: readonly unknown[]
  // What it says when that read failed. Also the assertion that the *right*
  // panel reported: every one of these sentences is unique on the page.
  reports: string
  // The reassuring reading it must not be showing at the same time.
  healthy: string
}

const panels: Panel[] = [
  {
    name: 'the fleet',
    failing: agentKeys.all,
    reports: 'could not load the fleet',
    // The breakdown band is drawn from the agents list, so a fleet read that
    // failed must not leave three donuts of a distribution nobody answered for.
    healthy: 'by status',
  },
  {
    name: 'converge failures',
    failing: LATEST_STATE,
    reports: 'the latest converge could not be read',
    // The banner this tile's number raises. Its absence is exactly why the tile
    // has to say something: no banner reads as "nothing failed to converge".
    healthy: 'failed to converge',
  },
  {
    name: 'behind config',
    failing: fileKeys.gitSource,
    reports: 'the git source could not be read',
    healthy: 'reporting a commit',
  },
  {
    name: 'orchestration runs',
    failing: orchestrationKeys.runs,
    reports: 'runs could not be loaded',
    healthy: 'nightly-bake',
  },
  {
    name: 'schedules',
    failing: scheduleKeys.all,
    reports: 'schedules could not be loaded',
    healthy: 'weekly-patch',
  },
]

describe.each(panels.map((panel) => [panel.name, panel] as const))(
  'the dashboard when the %s read fails',
  (_name, panel) => {
    it('reports its own failure and leaves its neighbours alone', async () => {
      const body = await render({ failing: panel.failing })

      expect(body).toContain(panel.reports)
      for (const other of panels) {
        if (other === panel) continue
        expect(body, `${other.name} reported a failure of its own`).not.toContain(other.reports)
      }
    })

    it('stops showing the reading it would have shown', async () => {
      const failed = await render({ failing: panel.failing })
      const answered = await render()

      // Both halves, because "the string is absent" is satisfied by a component
      // that threw: the same reading has to be present when the read answers.
      expect(answered).toContain(panel.healthy)
      expect(failed).not.toContain(panel.healthy)
    })

    it('never shows both readings at once', async () => {
      const failed = await render({ failing: panel.failing })
      const answered = await render()

      expect(failed).not.toBe(answered)
      expect(failed.includes(panel.reports) && failed.includes(panel.healthy)).toBe(false)
    })
  },
)

describe('the dashboard under partial failure', () => {
  // The page-level error branch used to return a single card in place of
  // everything, so one failed read blanked five panels that had answered - and
  // the fleet query is the one most likely to fail, being the biggest.
  it('keeps the panels that answered when the fleet read fails', async () => {
    const body = await render({ failing: agentKeys.all })

    expect(body).toContain('could not load the fleet')
    expect(body).toContain('nightly-bake')
    expect(body).toContain('weekly-patch')
    expect(body).toContain('converge activity')
    expect(body).toContain('events')
  })

  // The mirror of it: a panel that failed must not take the page down with it
  // either, which is what a thrown render inside a panel would look like.
  it('keeps the fleet surfaces when an automation read fails', async () => {
    const body = await render({ failing: scheduleKeys.all })

    expect(body).toContain('schedules could not be loaded')
    expect(body).toContain('by status')
    expect(body).toContain('web-01')
  })
})

describe('the dashboard before anything has answered', () => {
  // The state the page did not have. There was one page-level pending branch,
  // covering the fleet read alone; every other panel went straight to its empty
  // reading, so the first seconds of every visit - and the whole of a slow
  // controlplane - looked like a fleet with nothing wrong with it.
  it('says each panel is loading rather than showing a reading', async () => {
    const body = await render({ pending: true })

    for (const label of ['loading agents', 'loading runs', 'loading schedules', 'loading events']) {
      expect(body).toContain(label)
    }
    expect(body).toContain('loading converge activity')
  })

  it('offers none of the reassuring readings while it loads', async () => {
    const pending = await render({ pending: true })
    // Reachable, all three of them, from a read that answered with nothing -
    // which is the half of this that stops "the string is absent" being
    // satisfied by a panel that never rendered. The fleet is left populated for
    // the automation pair, because a fleet of zero is a whole-page state and
    // those two panels are not on the page at all in it.
    const noAgents = await render({ empty: [agentKeys.all] })
    const noAutomation = await render({ empty: [orchestrationKeys.runs, scheduleKeys.all] })

    for (const [claim, reachable] of [
      ['no agents yet', noAgents],
      ['no runs yet', noAutomation],
      ['no schedules yet', noAutomation],
    ] as const) {
      expect(pending, `${claim} rendered while the page was still loading`).not.toContain(claim)
      expect(reachable).toContain(claim)
    }
    // The health percentage is computed from the fleet list, so an unanswered
    // read would have printed "0% online" beside a skeleton.
    expect(pending).not.toContain('% online')
  })
})

describe('the dashboard stat tiles', () => {
  // Zero and unknown are different facts and the tiles rendered both as 0. On
  // this page that is the most dangerous possible bug: 0 converge failures and
  // 0 hosts behind config is a healthy fleet, and it is what both tiles said
  // over a request that had failed.
  it('separates a count of zero from a count nobody answered', async () => {
    const answered = await render()
    expect(tileValue(answered, 'converge failures')).toBe('1')
    expect(tileValue(answered, 'behind config')).toBe('0')
    expect(answered).toContain('2 of 2 reporting a commit')

    const noState = await render({ failing: LATEST_STATE })
    expect(tileValue(noState, 'converge failures')).toBe('—')

    const noSource = await render({ failing: fileKeys.gitSource })
    expect(tileValue(noSource, 'behind config')).toBe('—')
  })

  // The drift number is only a fact when there is a commit to compare against.
  // `isBehind` answers false without one, so a deployment with no git source
  // counted zero hosts behind and read as a fleet running exactly what was
  // pushed - over a source that had never pushed anything.
  it('does not claim a fleet is current when there is no commit to compare', async () => {
    const body = await render({ empty: [fileKeys.gitSource] })

    expect(tileValue(body, 'behind config')).toBe('—')
    expect(body).toContain('no git source configured')
    expect(body).not.toContain('reporting a commit')
  })
})

describe('the dashboard for a fleet of zero', () => {
  // The one whole-page state that is kept, and the distinction §1 turns on: an
  // empty fleet sends an operator to enrolment, an unreachable controlplane
  // sends them to the controlplane, and neither sentence may appear in the
  // other's place.
  it('offers the first-run panel, and not the failure', async () => {
    const empty = await render({ empty: [agentKeys.all] })
    const failed = await render({ failing: agentKeys.all, empty: [agentKeys.all] })

    expect(empty).toContain('no agents yet')
    expect(empty).not.toContain('could not load the fleet')

    expect(failed).toContain('could not load the fleet')
    expect(failed).not.toContain('no agents yet')
    expect(failed).not.toBe(empty)
  })
  // A fresh organisation lands here first, and the panel is the whole page, so
  // it carries the one thing to do next. It names the agent token rather than
  // the repository's development stack, which a real install does not have.
  it('points a fresh organisation at its agent token', async () => {
    const empty = await render({ empty: [agentKeys.all] })

    expect(empty).toContain('enrolling with its agent token')
    expect(empty).toContain('get the agent token')
    expect(empty).not.toContain('make stack.up')
  })
})

describe('the dashboard when the fleet read fails', () => {
  // The failure card is a dead end without a way to ask again: the query polls,
  // but an operator who has just restarted the controlplane should not have to
  // wait out the interval. The retry belongs to the failure alone.
  it('offers a retry on the failure card, and only there', async () => {
    const failed = await render({ failing: agentKeys.all })
    const answered = await render()

    expect(failed).toContain('could not load the fleet')
    expect(failed).toContain('retry')
    expect(answered).not.toContain('retry')
  })
})
