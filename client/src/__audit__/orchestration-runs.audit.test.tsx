import { describe, it } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from '@tanstack/react-router'
import { writePage, type PageCase } from './harness'
import type { Orchestration, OrchestrationRun, StepResult } from '@/lib/api/types'
import { ApiError } from '@/lib/api'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { View as RunsList } from '@/features/orchestrations/orchestration-runs/View'
import { View as RunDetail } from '@/features/orchestrations/orchestration-runs/Detail'

// Writes the orchestration runs list and the run detail page to .html for a
// WebKit render. Not an assertion test: the output is looked at. See harness.tsx
// for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// A real id, not the literal '$runId'. Detail.tsx reads it with
// `useParams({ strict: false })`, so the route has to carry a `$runId` segment
// *and* the URL has to match it - and the harness's flat tree uses `path` for
// both, so a history entry holding a literal `$runId` matches no param route
// (probed: zero matches, the page renders as an empty string, and an empty page
// reads as a page with no clipping at all). So the detail cases build their own
// two-level tree inside the harness's providers, and the harness's job narrows
// to the real stylesheet, the page inset and the width.
const RUN_ID = 'f0a91c3e-24b7-4d58-9a01-7c6e8b5d2f13'

function runRouter(): Promise<AnyRouter> {
  const rootRoute = createRootRoute()
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/orchestration-runs/$runId',
    component: RunDetail,
  })
  // Every other `to` this page links at. An unresolved one throws into the
  // router boundary, which also renders nothing.
  const others = ['/orchestration-runs', '/jobs/$jobId', '/orchestrations/$orchestrationId'].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute, ...others]),
    history: createMemoryHistory({ initialEntries: [`/orchestration-runs/${RUN_ID}`] }),
  })
  return router.load().then(() => router as AnyRouter)
}

// Opaque uuids, which is what the controlplane really writes into a step's
// job_id: 36 characters with no break opportunity anywhere in them.
const JOB_A = '8f14e45f-ceea-4b43-9c1e-6d7a2f0b39c4'
const JOB_B = 'c4f1a90d-7e52-4cb8-b6a3-1f8d05e27a6b'

// Operator-authored step names, which is what a konfig.hcl really declares. The
// first is the widest single identifier this page holds, and a *structured* one:
// it breaks at every `-`, so the wrapping rule for it is break-words.
const STEP_LONG = 'migrate-database-schema-and-seed-reference-data-eu-central-1-production'
const STEP_RESTART = 'restart-web-tier-behind-the-eu-central-1-load-balancer'
const STEP_ANNOUNCE = 'announce-the-deployment-to-the-platform-engineering-oncall-channel'

// A status word off a newer controlplane that this console has no reading for,
// so `reading()` keeps it verbatim and the pill holds 27 characters of somebody
// else's vocabulary, uppercased by the data-verbatim rule.
const UNKNOWN_STATUS = 'awaiting_maintenance_window' as StepResult['status']

const ORCHESTRATION_ID = '3f9c6ad2-5b71-4e08-8d42-0a6b91c7e5df'
const RUN_NAME = 'deploy-observability-node-exporter-to-eu-central-1-production'

const step = (s: StepResult): StepResult => s

// The run this page exists for: a deploy that died on its second step, with
// every later step abandoned by the engine. Step 2 carries the long name and a
// uuid job id; step 5 was left `running` by a controlplane that went away, and
// step 6 came back with a status word this console does not know - so the five
// readings the page derives are all on screen at once.
const FAILED_RUN: OrchestrationRun = {
  id: RUN_ID,
  orchestration_id: ORCHESTRATION_ID,
  name: RUN_NAME,
  status: 'failed',
  created_at: '2026-09-14T08:02:11Z',
  updated_at: '2026-09-14T08:14:22Z',
  steps: [
    step({
      name: 'preflight-agent-health',
      job_id: JOB_A,
      status: 'succeeded',
      returned: 12,
      total: 12,
    }),
    step({ name: STEP_LONG, job_id: JOB_B, status: 'failed', returned: 4, total: 12 }),
    step({ name: STEP_RESTART, status: 'skipped', returned: 0, total: 0 }),
    step({
      name: 'reload-traefik-dynamic-configuration',
      status: 'skipped',
      returned: 0,
      total: 0,
    }),
    step({ name: 'verify-node-exporter-scrape-targets', status: 'running', returned: 0, total: 0 }),
    step({ name: STEP_ANNOUNCE, status: UNKNOWN_STATUS, returned: 0, total: 0 }),
  ],
}

// The same orchestration mid-flight: one step in the air with a partial fan-out,
// and a tail that is genuinely pending rather than abandoned.
const LIVE_RUN: OrchestrationRun = {
  ...FAILED_RUN,
  status: 'running',
  steps: [
    step({
      name: 'preflight-agent-health',
      job_id: JOB_A,
      status: 'succeeded',
      returned: 12,
      total: 12,
    }),
    step({ name: STEP_LONG, job_id: JOB_B, status: 'running', returned: 7, total: 12 }),
    step({ name: STEP_RESTART, status: 'pending', returned: 0, total: 0 }),
    step({ name: STEP_ANNOUNCE, status: UNKNOWN_STATUS, returned: 0, total: 0 }),
  ],
}

const DEFINITION: Orchestration = {
  id: ORCHESTRATION_ID,
  name: RUN_NAME,
  steps: FAILED_RUN.steps.map((s) => ({ name: s.name }) as Orchestration['steps'][number]),
  created_at: '2026-08-01T09:00:00Z',
  updated_at: '2026-09-10T17:41:00Z',
}

// Six runs, the way a fleet's history really reads: long orchestration names,
// every status, and one run that died before a single step was ordered (its own
// requisite cycle), which is the row the "no steps recorded" sentence is for.
const RUNS: OrchestrationRun[] = [
  FAILED_RUN,
  {
    ...FAILED_RUN,
    id: 'b1',
    name: 'rotate-ingress-certificates-before-the-quarterly-compliance-audit',
    status: 'running',
    steps: LIVE_RUN.steps,
  },
  {
    ...FAILED_RUN,
    id: 'b2',
    name: 'baseline-hardening-sshd-across-every-datacentre',
    status: 'succeeded',
    steps: FAILED_RUN.steps.map((s) => step({ ...s, status: 'succeeded' })),
  },
  {
    ...FAILED_RUN,
    id: 'b3',
    name: 'reconcile-the-federated-inventory-import-from-the-cmdb',
    status: 'failed',
    steps: [],
  },
  {
    ...FAILED_RUN,
    id: 'b4',
    name: 'platform-observability-node-exporter-scrape-target-refresh',
    status: 'succeeded',
    steps: FAILED_RUN.steps.slice(0, 2).map((s) => step({ ...s, status: 'succeeded' })),
  },
  {
    ...FAILED_RUN,
    id: 'b5',
    name: 'announce-the-maintenance-window-to-platform-engineering-oncall',
    status: 'running',
    steps: FAILED_RUN.steps.slice(0, 3),
  },
]

const list: Omit<PageCase, 'name' | 'width' | 'seed'> = {
  path: '/orchestration-runs',
  component: RunsList,
  destinations: [
    '/orchestration-runs/$runId',
    '/automation/schedules',
    '/automation/orchestrations',
    '/jobs',
    '/documentation',
  ],
}

// One detail case: the harness mounts the page's own router, built in `seed`
// after the cache is seeded (the harness awaits it; router.load() is async and a
// component cannot await).
function run(name: string, seedCache?: (client: QueryClient) => void | Promise<void>) {
  let router: AnyRouter | undefined
  return {
    name,
    path: '/run',
    seed: async (client: QueryClient) => {
      await seedCache?.(client)
      router = await runRouter()
    },
    component: () => (router ? <RouterProvider router={router} /> : null),
  } satisfies Omit<PageCase, 'width'>
}

const cases: Omit<PageCase, 'width'>[] = [
  { ...list, name: 'runs', seed: (c) => c.setQueryData(orchestrationKeys.runs, RUNS) },
  { ...list, name: 'runs-empty', seed: (c) => c.setQueryData(orchestrationKeys.runs, []) },
  {
    ...list,
    name: 'runs-failed',
    seed: (c) =>
      c.prefetchQuery({
        queryKey: orchestrationKeys.runs,
        queryFn: () => Promise.reject(new Error('the request to the controlplane failed')),
      }),
  },
  run('run', (c) => {
    c.setQueryData(orchestrationKeys.run(RUN_ID), FAILED_RUN)
    c.setQueryData(orchestrationKeys.all, [DEFINITION])
  }),
  run('run-live', (c) => {
    c.setQueryData(orchestrationKeys.run(RUN_ID), LIVE_RUN)
    c.setQueryData(orchestrationKeys.all, [DEFINITION])
  }),
  // Nothing seeded: both queries are pending, which is the skeleton page.
  run('run-loading'),
  // A 404 (or a 400 for an id that is not a uuid) is the controlplane saying
  // there is no such run, which is the not-found reading and not the error one.
  run('run-missing', (c) =>
    c.prefetchQuery({
      queryKey: orchestrationKeys.run(RUN_ID),
      queryFn: () => Promise.reject(new ApiError(404, 'run not found')),
    }),
  ),
  run('run-failed', (c) =>
    c.prefetchQuery({
      queryKey: orchestrationKeys.run(RUN_ID),
      queryFn: () => Promise.reject(new ApiError(503, 'the controlplane is unreachable')),
    }),
  ),
]

describe('orchestration runs layout', () => {
  it.each(
    cases.flatMap((page) => [
      [`${page.name}-desktop`, page, undefined] as const,
      [`${page.name}-narrow`, page, 560] as const,
    ]),
  )('writes %s', async (name, page, width) => {
    await writePage({ ...page, name, width }, OUT)
  })
})

// ---------------------------------------------------------------------------
// Second pass: wrapping *quality*. The fixtures above are adversarial by
// design; these are the runs a fleet's history really holds - short hyphenated
// names, short step names - with one long row kept for contrast. The list
// question is whether the run name (min-w-40 + break-words) stays on one line
// for a typical name.
const TYPICAL_STEPS: StepResult[] = [
  step({ name: 'drain', job_id: JOB_A, status: 'succeeded', returned: 4, total: 4 }),
  step({ name: 'restart', job_id: JOB_B, status: 'succeeded', returned: 4, total: 4 }),
  step({ name: 'verify', status: 'succeeded', returned: 4, total: 4 }),
]

const TYPICAL_RUN: OrchestrationRun = {
  id: RUN_ID,
  orchestration_id: ORCHESTRATION_ID,
  name: 'web-tier-restart',
  status: 'succeeded',
  created_at: '2026-09-14T04:00:00Z',
  updated_at: '2026-09-14T04:06:00Z',
  steps: TYPICAL_STEPS,
}

const TYPICAL_RUNS: OrchestrationRun[] = [
  TYPICAL_RUN,
  { ...TYPICAL_RUN, id: 'y2', name: 'nightly-patch', status: 'running' },
  { ...TYPICAL_RUN, id: 'y3', name: 'rotate-tls', status: 'failed' },
  { ...TYPICAL_RUN, id: 'y4', name: 'observability', status: 'succeeded' },
  { ...TYPICAL_RUN, id: 'y5', name: 'inventory-sync', status: 'succeeded' },
  // One long row for contrast.
  { ...TYPICAL_RUN, id: 'y6', name: RUN_NAME, status: 'failed', steps: FAILED_RUN.steps },
]

const TYPICAL_DEFINITION: Orchestration = {
  ...DEFINITION,
  name: 'web-tier-restart',
  steps: TYPICAL_STEPS.map((s) => ({ name: s.name }) as Orchestration['steps'][number]),
}

const typicalCases: Omit<PageCase, 'width'>[] = [
  {
    ...list,
    name: 'runs-typical',
    seed: (c) => c.setQueryData(orchestrationKeys.runs, TYPICAL_RUNS),
  },
  run('run-typical', (c) => {
    c.setQueryData(orchestrationKeys.run(RUN_ID), TYPICAL_RUN)
    c.setQueryData(orchestrationKeys.all, [TYPICAL_DEFINITION])
  }),
]

describe('orchestration runs wrapping quality', () => {
  it.each(
    typicalCases.flatMap((page) => [
      [`${page.name}-desktop`, page, undefined] as const,
      [`${page.name}-1024`, page, 1024] as const,
    ]),
  )('writes %s', async (name, page, width) => {
    await writePage({ ...page, name, width }, OUT)
  })
})
