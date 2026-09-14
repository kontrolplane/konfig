import { describe, it } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import { Dialog } from '@/components/ui/dialog'
import { writePage, LONG, type PageCase } from './harness'
import type { Page, Task } from '@/lib/api/types'
import { agentKeys, agentTasksQuery } from '@/features/agents/queries'
import { TestReport } from '@/features/agents/components/TestReport'
import { DryRunNotice } from '@/features/agents/components/AgentDryRunDialog'
import { TaskDetail, View as Tasks } from '@/features/agents/views/$agentId/tasks/View'

// Writes the agent tasks tab and the dry-run report to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const AGENT = 'a-1'

// The tab reads its agent id through `useParams({ from: '/app/agents/$agentId' })`,
// so it can only render under a route tree of that shape - and writePage builds
// one flat route whose path is also the URL it loads, which a `$param` path
// cannot be (probed: a URL segment written `$agentId` matches no param route,
// so the page came back as 0 chars). So the page component handed to the
// harness is a second RouterProvider holding the real shape: the pathless `app`
// layout route, the detail route beneath it, the tab beneath that. The
// QueryClientProvider is still the harness's, so `seed` below reaches the tab's
// query as usual.
function tab() {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: 'tasks', component: Tasks }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT}/tasks`] }),
  })
  return router
}

const task = (fields: Partial<Task>): Task => ({
  id: crypto.randomUUID(),
  agent_id: AGENT,
  task_type: 'state',
  payload: {},
  status: 'completed',
  created_at: '2026-09-14T08:14:22Z',
  ...fields,
})

// `total` above the page length, so the "showing the newest N of M" line renders.
const page = (items: Task[]): Page<Task> => ({
  items,
  total: items.length + 412,
  page: 1,
  limit: 15,
})

// A four-line converge report: the summary line the outcome cell reads its
// headline off, then the per-resource lines the dialog's report renders.
const CONVERGE = [
  'summary: 3 changed, 0 failed, 0 skipped, 31 unchanged',
  `file.${LONG.path}: would change`,
  `service.traefik: applied (restarted after ${LONG.path} changed)`,
  'package.node-exporter: unchanged (only_if)',
].join('\n')

// stdout from a command task: the command echoed back with its output, which is
// how the outcome cell ends up holding a shell line with spaces in it.
const STDOUT = [
  `+ ${LONG.command}`,
  'Job for traefik.service failed because the control process exited with error code.',
  'See "systemctl status traefik.service" and "journalctl -xeu traefik.service" for details.',
  ...Array.from(
    { length: 40 },
    (_, i) =>
      `sep 14 08:14:${String(i).padStart(2, '0')} ${LONG.hostname} traefik[2481]: level=error msg="failed to load configuration" file=${LONG.path}`,
  ),
].join('\n')

// The unbreakable line: a stderr dump with no space in it at all, which is the
// shape `break-words` has to cap rather than the shape it can wrap.
const UNBREAKABLE =
  'error=dial_tcp_10.4.19.203:4222_connect_connection_refused;attempts=3;elapsed=1.4s;token=' +
  LONG.sha +
  LONG.sha +
  ';url=https://controlplane.kontrolplane.example/api/v1/agents/9f2c4a7e-1b83-d560-4fa2-19c8e73b0d41/tasks/dispatch?retry=3&trace=' +
  LONG.sha

const history: Task[] = [
  // A converge that did something, with the longest resource ids the console
  // sees.
  task({ result: CONVERGE }),
  // A failed command: the outcome cell shows the error, the pane holds stdout.
  task({
    task_type: 'command',
    status: 'failed',
    payload: { command: LONG.command, timeout: 120 },
    error: `command exited 1: ${LONG.command}`,
    result: STDOUT,
  }),
  // A failed command whose error is one unbreakable token.
  task({
    task_type: 'command',
    status: 'failed',
    payload: { command: LONG.command },
    error: UNBREAKABLE,
  }),
  // A converge that failed: the report is the body, the count is the headline.
  task({
    status: 'failed',
    error: '1 of 34 resource(s) failed',
    result: `summary: 1 changed, 1 failed, 0 skipped, 32 unchanged\nservice.node-exporter: failed (${LONG.error})`,
  }),
  // In flight, both of them, and a terminal task that reported nothing at all.
  task({ status: 'running' }),
  task({ status: 'pending' }),
  task({ task_type: 'command', status: 'completed', payload: { command: LONG.command } }),
  // One quiet converge, so the "hide unchanged" toggle is on screen.
  task({ result: 'summary: 0 changed, 0 failed, 0 skipped, 34 unchanged' }),
]

async function tasksPage(name: string, width: number | undefined, seed: PageCase['seed']) {
  const router = tab()
  await router.load()
  await writePage(
    {
      name,
      width,
      path: '/tasks',
      component: () => <RouterProvider router={router} />,
      seed,
    },
    OUT,
  )
}

const loaded = (client: QueryClient) => client.setQueryData(agentKeys.tasks(AGENT), page(history))

// The dry-run report, which lives inside a Radix dialog and so cannot be
// reached by mounting AgentDryRunDialog here (§2: a portal does not render).
// The report component itself is what holds the unbounded content, so it is
// rendered in the dialog's own frame - the notice above it, the 5xl cap, the
// card surface - and looked at that way.
function DryRun() {
  const report = task({
    status: 'failed',
    error: '1 of 34 resource(s) failed',
    result: [
      'summary: 3 changed, 1 failed, 2 skipped, 28 unchanged',
      `file.${LONG.path}: would change`,
      '@@ -3,2 +3,2 @@',
      '-    rate: 100',
      '+    rate: 250',
      `service.traefik: failed (${LONG.command}: exit status 1: ${LONG.error})`,
      `package.${LONG.module}: skipped (requisite service.traefik failed)`,
      'beacons: 4 configured',
      UNBREAKABLE,
    ].join('\n'),
  })
  return (
    <div className="space-y-6">
      <div className="w-full max-w-5xl space-y-4 rounded-xl bg-card p-6 ring-1 ring-foreground/10">
        <DryRunNotice />
        <TestReport task={report} isLoading={false} />
      </div>
      <div className="w-full max-w-5xl space-y-4 rounded-xl bg-card p-6 ring-1 ring-foreground/10">
        <DryRunNotice />
        <TestReport task={task({ status: 'completed' })} isLoading={false} />
      </div>
      <div className="w-full max-w-5xl space-y-4 rounded-xl bg-card p-6 ring-1 ring-foreground/10">
        <DryRunNotice />
        <TestReport task={undefined} isLoading={false} isError />
      </div>
    </div>
  )
}

// The task-detail dialog. Radix portals DialogContent, so the panel cannot be
// rendered by opening the dialog (§2) - but TaskDetail is exported, and its two
// panes are the whole point of auditing this tab, so it is rendered inside a
// frame carrying DialogContent's own geometry: the grid, the gap, the p-4 inset
// and the sm:max-w-5xl the call site sets. A `<Dialog open>` around it only
// supplies the context DialogTitle reads; it draws nothing.
function DialogFrame({ children }: { children: React.ReactNode }) {
  return (
    <Dialog open>
      <div className="grid w-full max-w-5xl gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10">
        {children}
      </div>
    </Dialog>
  )
}

// A command task (the `pre` output pane and the payload beside it), a converge
// (the structured report), and a task that has not answered yet.
function Detail() {
  return (
    <div className="space-y-6">
      <DialogFrame>
        <TaskDetail task={history[1]!} />
      </DialogFrame>
      <DialogFrame>
        <TaskDetail task={history[0]!} />
      </DialogFrame>
      <DialogFrame>
        <TaskDetail task={history[5]!} />
      </DialogFrame>
    </div>
  )
}

// A command that succeeded and printed 43 lines, on a page of its own so the
// whole pane fits one render. This is the only way to see the `pre` output pane
// at all: taskOutcome gives a command task `error || result`, so a *failed*
// command's stdout never reaches the pane (see the report for this pass).
function Stdout() {
  return (
    <DialogFrame>
      <TaskDetail
        task={task({
          task_type: 'command',
          payload: { command: LONG.command, timeout: 120 },
          result: STDOUT,
        })}
      />
    </DialogFrame>
  )
}

describe('agent tasks tab layout', () => {
  it.each([
    ['agent-tasks-desktop', undefined],
    ['agent-tasks-narrow', 560],
  ])('writes %s', async (name, width) => {
    await tasksPage(name as string, width as number | undefined, loaded)
  })

  // The two readings that both leave the table with no rows.
  it('writes agent-tasks-empty', async () => {
    await tasksPage('agent-tasks-empty', undefined, (client) =>
      client.setQueryData(agentKeys.tasks(AGENT), { items: [], total: 0, page: 1, limit: 15 }),
    )
  })

  it('writes agent-tasks-failed', async () => {
    await tasksPage('agent-tasks-failed', undefined, (client) =>
      client.prefetchQuery({
        ...agentTasksQuery(AGENT),
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      }),
    )
  })

  it.each([
    ['agent-task-detail-desktop', undefined],
    ['agent-task-detail-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        width: width as number | undefined,
        path: '/task-detail',
        component: Detail,
      },
      OUT,
    )
  })

  it.each([
    ['agent-task-stdout-desktop', undefined],
    ['agent-task-stdout-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        width: width as number | undefined,
        path: '/task-stdout',
        component: Stdout,
      },
      OUT,
    )
  })

  it.each([
    ['agent-dryrun-desktop', undefined],
    ['agent-dryrun-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        width: width as number | undefined,
        path: '/dry-run',
        component: DryRun,
      },
      OUT,
    )
  })
})
