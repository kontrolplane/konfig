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

import type { Page, Task } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { agentKeys, agentTasksQuery } from '@/features/agents/queries'
import { View } from './View'

// One agent's task history, and the four readings it has to keep apart.
//
// This tab polls every five seconds - the fastest poll in the console - because
// a just-dispatched apply is meant to be watched moving pending → running →
// completed with the tab open. That makes every §1 collapse worse here than
// elsewhere: the states are not rare edges, they are what an operator is
// looking at while the answer is still arriving.
//
// The two that matter most are the two that both leave the table with no rows.
// "no tasks yet" tells an operator this host has never converged and never run
// a command, which is a claim about the machine. Only a controlplane that
// actually answered is entitled to make it - and a host that has converged a
// thousand times, whose history simply failed to load, must never be described
// that way.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it means to retry it. Without this every seeded
// failure below renders as the loading skeleton and asserts nothing about the
// error state at all.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const AGENT_ID = 'a-1'

const task = (fields: Partial<Task>): Task => ({
  id: 't1',
  agent_id: AGENT_ID,
  task_type: 'state',
  payload: {},
  status: 'completed',
  created_at: '2026-01-01T00:00:00Z',
  ...fields,
})

const page = (items: Task[]): Page<Task> => ({
  items,
  total: items.length,
  page: 1,
  limit: 50,
})

// A converge that changed nothing: the shape "hide unchanged" drops, and the
// bulk of a steady host's history.
const QUIET = 'summary: 0 changed, 0 failed, 0 skipped, 12 unchanged'

const history: Task[] = [
  task({ id: 't-quiet', result: QUIET }),
  task({
    id: 't-broke',
    status: 'failed',
    error: '1 of 34 resource(s) failed',
    result: 'summary: 1 changed, 1 failed, 0 skipped, 32 unchanged\nservice.broken: failed',
  }),
  task({ id: 't-running', status: 'running' }),
  task({ id: 't-waiting', status: 'pending' }),
  task({ id: 't-quiet-command', task_type: 'command', result: '' }),
]

type Mode = 'pending' | 'failed' | 'empty' | 'all-unchanged' | 'data' | 'stale'

async function render(mode: Mode): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  const key = agentKeys.tasks(AGENT_ID)

  const seed = (items: Task[]) => client.setQueryData(key, page(items))
  const fail = () =>
    client.prefetchQuery({
      ...agentTasksQuery(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })

  if (mode === 'failed') await fail()
  else if (mode === 'empty') seed([])
  else if (mode === 'all-unchanged') seed([task({ id: 't-quiet', result: QUIET })])
  else if (mode === 'data') seed(history)
  else if (mode === 'stale') {
    // A history already on screen whose next poll failed. Seeded in that order
    // on purpose: the query ends holding both `data` and an error, which is the
    // state a five-second poll spends its failures in and the one the tab has
    // to keep its rows through.
    seed(history)
    await fail()
  }
  // 'pending' seeds nothing at all, which is the first load.

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  // The view reads the agent id through `useParams({ from: '/app/agents/$agentId' })`,
  // so the tree has to mirror the real one's shape: the pathless `app` layout
  // route, the detail route beneath it, and the tab beneath that.
  const detailRoute = createRoute({
    getParentRoute: () => appRoute,
    path: '/agents/$agentId',
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: 'tasks', component: View }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/tasks`] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A render that threw is swallowed by the router's boundary and comes back as
  // an empty string, which satisfies every negative assertion below without a
  // page having been drawn at all.
  expect(markup.length).toBeGreaterThan(500)

  return markup
}

function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('a task history with nothing in the table', () => {
  it('names the control plane rather than offering the first-run panel', async () => {
    const body = text(await render('failed'))

    expect(body).toContain('could not load task history')
    expect(body).toContain('the request for this agent')
    expect(body).not.toContain('no tasks yet')
  })

  // The other half, and the reason the assertion above is about which state
  // rendered rather than about a string that is merely absent: a host that has
  // genuinely never run anything is a real reading, and there the first-run
  // panel is the right one.
  it('tells a genuinely empty history how a task gets here', async () => {
    const body = text(await render('empty'))

    expect(body).toContain('no tasks yet')
    expect(body).toContain('tasks appear here when this agent converges')
    expect(body).not.toContain('could not load task history')
  })

  it('never shows both readings at once', async () => {
    const failed = text(await render('failed'))
    const empty = text(await render('empty'))

    expect(failed).not.toBe(empty)
    expect(failed.includes('no tasks yet') && failed.includes('could not load')).toBe(false)
  })

  // A filter that hid everything is a third reading. Without it, a steady host
  // whose every converge was quiet - the healthy case - reads as a host that
  // has never done anything, and the panel says so while the toggle above it
  // says there are twelve tasks it is holding back.
  it('says the filter hid the history rather than that there is none', async () => {
    const body = text(await render('all-unchanged'))

    expect(body).toContain('every run here was unchanged')
    expect(body).not.toContain('no tasks yet')
    expect(body).not.toContain('could not load task history')
  })

  // The first load is neither of the two above. Flashing "no tasks yet" for one
  // paint and then a full history teaches an operator to distrust the panel.
  it('says neither while the first request is still in flight', async () => {
    const markup = await render('pending')
    const body = text(markup)

    expect(body).not.toContain('no tasks yet')
    expect(body).not.toContain('could not load task history')
    // One announcement for the surface, naming what is on its way (§2).
    expect(body).toContain('loading tasks')
    expect(markup).toContain('aria-busy="true"')
  })

  it('drops aria-busy once the data is there', async () => {
    expect(await render('data')).not.toContain('aria-busy="true"')
  })
})

describe('a task history that loaded', () => {
  it('shows a row per task with the status as a word, not a colour', async () => {
    const body = text(await render('data'))

    expect(body).toContain('failed')
    expect(body).toContain('running')
    expect(body).toContain('pending')
    expect(body).toContain('1 of 34 resource(s) failed')
  })

  // Three tasks carry no result, and they are three different facts. A task
  // nobody has picked up yet and a task an agent is still working on have not
  // reported; a completed command that printed nothing reported nothing. The
  // dash that used to stand for all three said which was which to nobody.
  it('separates a task that has not reported from one that reported nothing', async () => {
    const body = text(await render('data'))

    expect(body).toContain('no report yet')
    expect(body).toContain('no output')
  })

  // The quiet converges are dropped by default and the toggle says how many,
  // so the history is not silently shorter than it is.
  it('offers the unchanged runs it is holding back', async () => {
    const body = text(await render('data'))

    expect(body).toContain('hide unchanged')
  })

  // A failed poll over rows that are already on screen is not the error state:
  // the rows are real and still the best thing known about this host. Blanking
  // them for an error panel would replace a true history with a sentence the
  // operator can do nothing about.
  it('keeps a stale history through a failed poll and says it is stale', async () => {
    const body = text(await render('stale'))

    expect(body).toContain('1 of 34 resource(s) failed')
    expect(body).toContain('the last refresh failed')
    expect(body).not.toContain('could not load task history')
    expect(body).not.toContain('no tasks yet')
  })

  it('does not claim staleness when the poll is answering', async () => {
    expect(text(await render('data'))).not.toContain('the last refresh failed')
  })
})

// The timeline card is drawn in every state rather than appearing with the
// first parsed converge. It used to be guarded on there being marks, which put
// a card-sized layout shift on the one tab in the console that polls every five
// seconds: the table jumped down the page as the first poll landed, and a click
// aimed at a row landed on the row above it.
describe('the converge timeline above the table', () => {
  it('holds its place in every state', async () => {
    for (const mode of ['pending', 'failed', 'empty', 'data'] as const) {
      expect(text(await render(mode))).toContain('converge activity')
    }
  })

  // And it says which of the three it is in, rather than showing bare rails
  // that mean "loading", "we could not ask" and "this host has never
  // converged" indifferently.
  it('does not call a failed request a host that never converged', async () => {
    const failed = text(await render('failed'))
    const empty = text(await render('empty'))

    expect(empty).toContain('no converges recorded for this host yet')
    expect(failed).not.toContain('no converges recorded for this host yet')
  })
})
