import { describe, it } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { writePage, LONG, type PageCase } from './harness'
import type { Job, JobAgentResult } from '@/lib/api/types'
import { jobKeys } from '@/features/jobs/queries'
import { View as JobsList } from '@/features/jobs/views/View'
import { View as JobDetail } from '@/features/jobs/views/Detail'

// Writes both job surfaces to .html for a WebKit render. Not an assertion test:
// the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const LIMIT = 25

// The shapes the two endpoints really answer with, kept apart because the
// roll-up reads a different field on each: GET /jobs sends `agents: null` and a
// `failed` aggregate, GET /jobs/{id} sends the array and leaves `failed` at 0.
function listJob(over: Partial<Job>): Job {
  return {
    id: crypto.randomUUID(),
    organisation_id: '00000000-0000-0000-0000-000000000000',
    function: 'command',
    targets: 100,
    created_at: '2026-09-14T08:14:22Z',
    // The wire really sends the key with a literal null here.
    agents: null,
    returned: 100,
    total: 100,
    complete: true,
    failed: 0,
    ...over,
  } as Job
}

// Eight rows, one per reading jobRollup can give, plus the two free-form wire
// strings this table has no control over: `function` and `trigger`.
const jobs: Job[] = [
  // The mixed reading, which is the label the outcome column has to hold.
  listJob({ trigger: 'schedule:nightly-security-patching', failed: 2 }),
  // The console validates `function` not at all, so this row is the degradation
  // case rather than a shape the fleet produces: the controlplane's
  // resolveFunction rejects any function outside its vocabulary (ping, command,
  // query, package, service, file, reboot, converge), so a command line can
  // never arrive in this column - it arrives in `args.command`, on the detail
  // page. Kept because a value longer than we expect must wrap at its spaces
  // rather than overflow the cell.
  listJob({
    function: LONG.command,
    trigger: 'reactor:disk-pressure-eu-central-1-observability',
    targets: 6,
    returned: 6,
    total: 6,
    failed: 1,
  }),
  // In flight, and the trigger column's longest realistic value.
  listJob({
    function: 'converge',
    trigger: 'orchestration:platform-rollout-eu-central-1/step-3-restart-edge',
    returned: 40,
    complete: false,
  }),
  // A failure while still in flight: the two-number label.
  listJob({ function: 'query', returned: 40, complete: false, failed: 2 }),
  // No summary at all: "not reported".
  listJob({ function: 'ping', returned: undefined, total: undefined, complete: undefined }),
  // A selector that matched nothing: "no agents targeted", the longest label.
  listJob({ function: 'command', targets: 0, returned: 0, total: 0 }),
  // Every answer a failure.
  listJob({ function: 'package', targets: 12, returned: 12, total: 12, failed: 12 }),
  // Clean, and an operator's own run, so the trigger cell renders its
  // placeholder rather than a value.
  listJob({ function: 'ping', trigger: undefined, targets: 3, returned: 3, total: 3 }),
]

const list: Omit<PageCase, 'name' | 'width'> = {
  path: '/jobs',
  component: JobsList,
  // Every other `to` the page links at - the rows, and the flow panel above
  // them. An unresolved one throws into the router boundary and renders '',
  // which looks like a page with no clipping at all.
  destinations: [
    '/jobs/$jobId',
    '/agents',
    '/profiles',
    '/automation',
    '/automation/schedules',
    '/automation/orchestrations',
    '/events',
    '/documentation',
  ],
  seed: (client) => {
    // A total well past one page, so the Pagination row renders.
    client.setQueryData(jobKeys.list(1), { items: jobs, total: 214, page: 1, limit: LIMIT })
  },
}

const listEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(jobKeys.list(1), { items: [], total: 0, page: 1, limit: LIMIT })
  },
}

const listFailed: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: async (client) => {
    await client.prefetchQuery({
      queryKey: jobKeys.list(1),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// ---------------------------------------------------------------- detail page

const JOB_ID = 'b7f1c0de-4a52-4f7f-9d31-8c2e6a1b40f5'

function result(over: Partial<JobAgentResult>): JobAgentResult {
  return {
    agent_id: crypto.randomUUID(),
    task_id: crypto.randomUUID(),
    status: 'completed',
    ...over,
  } as JobAgentResult
}

// 40 lines of journalctl, which is what `konfig run` really pipes back: long
// lines, a timestamp prefix, and no break opportunity inside a unit name.
const STDOUT = Array.from(
  { length: 40 },
  (_, i) =>
    `Sep 14 08:14:${String(22 + i).padStart(2, '0')} web-edge-07.eu-central-1.prod.internal traefik[10${i}]: time="2026-09-14T08:14:${String(22 + i).padStart(2, '0')}Z" level=info msg="Configuration loaded from provider file" providerName=file routersCount=${i}`,
).join('\n')

const STDERR = `Job for traefik.service failed because the control process exited with error code.
See "systemctl status traefik.service" and "journalctl -xeu traefik.service" for details.
traefik.service: Main process exited, code=exited, status=1/FAILURE
traefik.service: Failed with result 'exit-code'.
error while building configuration: /etc/traefik/dynamic/middlewares-ratelimit.yml: yaml: line 14: mapping values are not allowed in this context`

const results: JobAgentResult[] = [
  // Two failures with multi-line stderr. The second carries no output at all,
  // only the error, which is the shape a sweep or sshfleet leaves behind.
  result({ agent_id: '6d3a09c1-1f4e-4c8b-9f0a-2b7d5e8c1a34', status: 'failed', result: STDERR }),
  result({ agent_id: LONG.hostname, status: 'failed', error: LONG.error }),
  // The long one: 40 lines of stdout in a max-h-80 pane that has to scroll
  // inside itself.
  result({ agent_id: '0a91be47-5c2d-4e19-8b6f-3d7a0c4e2519', result: STDOUT }),
  // A status this console has never heard of, kept verbatim.
  result({
    agent_id: 'f4c82b10-9e7a-4d35-b1c8-6a05e93f2d7b',
    status: 'deferred_to_maintenance_window' as JobAgentResult['status'],
  }),
  // Dispatched and silent: the common reading on a page that polls.
  result({ agent_id: 'c18e5d29-3b6f-40a7-95e2-7f1d8c0b4a63', status: 'pending' }),
  // Clean, and short, so the same card layout can be read both ways.
  result({
    agent_id: '2e7b4f80-6a1c-49d3-8e05-b9c3f2a71d48',
    result: 'traefik.service restarted\n',
  }),
]

const job: Job = {
  id: JOB_ID,
  organisation_id: '00000000-0000-0000-0000-000000000000',
  trigger: 'reactor:disk-pressure-eu-central-1-observability',
  function: 'command',
  // The args payload: the command that was dispatched, plus the selector and
  // batch size that decided who got it. `command` is under PayloadView's
  // 60-character inline threshold on purpose in one of the two cases below.
  args: {
    command: LONG.command,
    selector: LONG.selector,
    batch: 25,
    timeout: '120s',
  },
  targets: 8,
  created_at: '2026-09-14T08:14:22Z',
  agents: results,
  returned: 4,
  total: 8,
  complete: false,
  failed: 0,
}

// A second args payload whose command sits *under* the inline threshold, so
// PayloadView renders it beside its label with break-all rather than as a
// highlighted block. That is the path §4 warns about.
const shortArgs: Job = {
  ...job,
  args: { command: 'systemctl restart traefik --no-pager', selector: LONG.selector },
}

// The 40-line pane on its own and at the top of the page, because the whole
// page is taller than one thumbnail and the pane is what has to scroll inside
// itself rather than lengthen the body.
const stdoutOnly: Job = {
  ...job,
  args: undefined,
  agents: [results[2]],
  targets: 1,
  total: 1,
  returned: 1,
  complete: true,
}

// `function` as a whole command line, which is what the page renders as its
// subject.
const longTitle: Job = { ...job, function: LONG.command }

type Roll = 'loaded' | 'inline-args' | 'stdout' | 'long-title' | 'pending' | 'notfound' | 'failed'

// The real route shape, so `useParams` resolves a concrete id rather than the
// literal '$jobId' the harness's flat router would give it.
function detail(name: string, width: number | undefined, roll: Roll): PageCase {
  const rootRoute = createRootRoute()
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs/$jobId', component: JobDetail }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/jobs/${JOB_ID}`] }),
  })

  return {
    name,
    width,
    path: '/',
    seed: async (client: QueryClient) => {
      if (roll === 'loaded') client.setQueryData(jobKeys.detail(JOB_ID), job)
      if (roll === 'inline-args') client.setQueryData(jobKeys.detail(JOB_ID), shortArgs)
      if (roll === 'stdout') client.setQueryData(jobKeys.detail(JOB_ID), stdoutOnly)
      if (roll === 'long-title') client.setQueryData(jobKeys.detail(JOB_ID), longTitle)
      // Loaded and genuinely absent, which is the 404 panel.
      if (roll === 'notfound') client.setQueryData(jobKeys.detail(JOB_ID), null)
      if (roll === 'failed') {
        await client.prefetchQuery({
          queryKey: jobKeys.detail(JOB_ID),
          queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
        })
      }
      // 'pending' seeds nothing: no effects run in this renderer, so the query
      // stays pending rather than firing a request.
      await inner.load()
    },
    component: () => <RouterProvider router={inner} />,
  }
}

describe('jobs layout', () => {
  it.each([
    ['jobs-list-desktop', list, undefined],
    ['jobs-list-narrow', list, 560],
    ['jobs-list-empty', listEmpty, undefined],
    ['jobs-list-empty-narrow', listEmpty, 560],
    ['jobs-list-failed', listFailed, undefined],
    ['jobs-list-failed-narrow', listFailed, 560],
  ])('writes %s', async (name, page, width) => {
    await writePage(
      {
        ...(page as Omit<PageCase, 'name' | 'width'>),
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })

  it.each([
    ['job-detail-desktop', undefined, 'loaded'],
    ['job-detail-narrow', 560, 'loaded'],
    ['job-detail-inline-args', undefined, 'inline-args'],
    ['job-detail-inline-args-narrow', 560, 'inline-args'],
    ['job-detail-stdout', undefined, 'stdout'],
    ['job-detail-stdout-narrow', 560, 'stdout'],
    ['job-detail-long-title', undefined, 'long-title'],
    ['job-detail-long-title-narrow', 560, 'long-title'],
    ['job-detail-loading', undefined, 'pending'],
    ['job-detail-loading-narrow', 560, 'pending'],
    ['job-detail-notfound', undefined, 'notfound'],
    ['job-detail-notfound-narrow', 560, 'notfound'],
    ['job-detail-failed', undefined, 'failed'],
    ['job-detail-failed-narrow', 560, 'failed'],
  ])('writes %s', async (name, width, roll) => {
    await writePage(detail(name as string, width as number | undefined, roll as Roll), OUT)
  })
})

// -------------------------------------------------------------- typical rows
//
// §8: the fixture above is adversarial by design - a whole command line in
// `function`, a 62-character orchestration step in `trigger` - and it only
// proved nothing is clipped. It cannot answer whether a *typical* run sits on
// one line, because no row in it is typical. This is the fleet content an
// operator actually has, with one long row at the end for contrast.
const typicalJobs: Job[] = [
  listJob({ function: 'command', trigger: undefined, targets: 12, returned: 12, total: 12 }),
  listJob({
    function: 'converge',
    trigger: 'schedule:nightly-patch',
    targets: 40,
    returned: 40,
    total: 40,
  }),
  listJob({ function: 'ping', trigger: undefined, targets: 3, returned: 3, total: 3 }),
  listJob({
    function: 'package',
    trigger: 'reactor:disk-pressure',
    targets: 8,
    returned: 8,
    total: 8,
    failed: 1,
  }),
  listJob({
    function: 'service',
    trigger: 'webhook:forge',
    targets: 6,
    returned: 4,
    complete: false,
  }),
  listJob({
    function: 'file',
    trigger: 'schedule:hourly-sync',
    targets: 100,
    returned: 100,
    total: 100,
  }),
  // The one long row, for contrast: the fallback working, not a defect.
  listJob({
    function: 'query',
    trigger: 'orchestration:platform-rollout-eu-central-1/step-3-restart-edge',
    targets: 6,
    returned: 6,
    total: 6,
    failed: 2,
  }),
]

const typicalList: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(jobKeys.list(1), { items: typicalJobs, total: 214, page: 1, limit: LIMIT })
  },
}

// A typical detail page: a short command in args, a handful of agents, one
// short stdout. The `job id` row's label-over-value stack is what this is for.
const typicalJob: Job = {
  id: JOB_ID,
  organisation_id: '00000000-0000-0000-0000-000000000000',
  trigger: 'schedule:nightly-patch',
  function: 'command',
  args: { command: 'systemctl restart traefik', selector: 'role=web', batch: 25 },
  targets: 3,
  created_at: '2026-09-14T08:14:22Z',
  agents: [
    result({ agent_id: 'web-01', result: 'traefik.service restarted\n' }),
    result({ agent_id: 'cache-03', status: 'pending' }),
    result({
      agent_id: 'db-02.eu-west-1',
      status: 'failed',
      error: 'unit traefik.service not found',
    }),
  ],
  returned: 2,
  total: 3,
  complete: false,
  failed: 1,
}

function typicalDetail(name: string, width: number | undefined): PageCase {
  const rootRoute = createRootRoute()
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs/$jobId', component: JobDetail }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/jobs/${JOB_ID}`] }),
  })
  return {
    name,
    width,
    path: '/',
    seed: async (client: QueryClient) => {
      client.setQueryData(jobKeys.detail(JOB_ID), typicalJob)
      await inner.load()
    },
    component: () => <RouterProvider router={inner} />,
  }
}

describe('jobs wrapping quality', () => {
  it('writes jobs-typical-list-desktop', async () => {
    await writePage({ ...typicalList, name: 'jobs-typical-list-desktop', width: undefined }, OUT)
  })
  it('writes jobs-typical-detail-desktop', async () => {
    await writePage(typicalDetail('jobs-typical-detail-desktop', undefined), OUT)
  })
})
