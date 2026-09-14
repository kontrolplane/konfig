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
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, Orchestration, Schedule } from '@/lib/api/types'
import { scheduleKeys } from '@/features/schedules/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { agentKeys } from '@/features/agents/queries'
import { View as SchedulesList } from '@/features/schedules/views/View'
import { View as ScheduleDetail } from '@/features/schedules/views/Detail'
import { ListBody, ListCard } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CalendarClock } from 'lucide-react'

// Writes the schedules list and a schedule's detail page to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The harness uses `path` as both the route path and the history entry, and a
// history entry containing a literal `$scheduleId` matches no param route
// (probed: zero matches, the page renders as an empty string, which reads as a
// page with no clipping at all). So the detail cases mount their own router -
// the same three routes the page links between - inside the harness's providers,
// and the harness's job narrows to the real stylesheet, the page inset and the
// width. Built in `seed`, which the harness awaits, because router.load() is
// async and a component cannot await.
const ID = 'sched-1'

function detailRouter(): Promise<AnyRouter> {
  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/schedules/$scheduleId',
        component: ScheduleDetail,
      }),
      createRoute({ getParentRoute: () => rootRoute, path: '/automation/schedules' }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/orchestrations/$orchestrationId',
      }),
      createRoute({ getParentRoute: () => rootRoute, path: '/documentation' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/schedules/${ID}`] }),
  })
  return router.load().then(() => router as AnyRouter)
}

// 58 characters, no space and no hyphen: a fully-qualified function name as a
// konfig.hcl schedule block really names one. This is the unbroken token in the
// list's widest column.
const FUNCTION = 'platform.observability.node_exporter.reload_scrape_targets'

// 56 characters with hyphens, which is the orchestration naming convention in
// the repo this console is built against.
const ORCHESTRATION = 'quarterly-edge-ingress-certificate-rotation-eu-central-1'

const ORCH_ID = 'b7e41c9a-2f58-4d13-9c06-8ae5f2d71b40'

// An orchestration id the orchestrations list does not carry, so the cell falls
// back to the raw uuid: 36 characters with four break opportunities.
const DANGLING = '0c4f9d18-7b62-4e5a-a319-5d8f0b6ce274'

const schedule = (over: Partial<Schedule>): Schedule => ({
  id: crypto.randomUUID(),
  name: 'nightly-converge',
  cron: '0 3 * * *',
  kind: 'run',
  target: { function: 'converge' },
  created_at: '2026-08-01T09:00:00Z',
  updated_at: '2026-09-12T17:41:03Z',
  ...over,
})

const schedules: Schedule[] = [
  // A phraseable, clock-anchored expression: the sentence, the zone qualifier
  // and the expression are three pieces of text in one cell, under a name long
  // enough to want the whole first column.
  schedule({
    name: 'nightly-converge-of-every-edge-node-in-eu-central-1-production',
    cron: '30 6 * * 1-5',
    kind: 'run',
    target: {
      function: FUNCTION,
      selector: {
        requirements: [
          { fact: 'role', operator: 'equals', value: 'edge' },
          { fact: 'datacentre', operator: 'in', values: ['eu-central-1', 'eu-west-1'] },
        ],
      },
    },
    last_run_at: '2026-09-14T06:30:00Z',
  }),
  // Too unusual to phrase, so the raw expression stands alone in the cell.
  schedule({
    name: 'ratelimit-window-sweep',
    cron: '*/15 0-6,18-23 * * 1-5',
    kind: 'run',
    target: { function: 'traefik.reload_dynamic_configuration' },
    last_run_at: '2026-09-14T08:15:00Z',
  }),
  // Valid, synced, and no calendar can satisfy it: the NeverMark case.
  schedule({
    name: 'february-thirtieth-database-vacuum',
    cron: '0 0 30 2 *',
    kind: 'run',
    target: { function: 'postgresql.vacuum_full' },
  }),
  // An orchestration kind whose name we hold.
  schedule({
    name: 'certificate-rotation',
    cron: '0 2 * * 0',
    kind: 'orchestration',
    target: { orchestration_id: ORCH_ID },
    last_run_at: '2026-09-13T02:00:00Z',
  }),
  // An orchestration kind whose name we do not, so the cell holds the uuid.
  schedule({
    name: 'monthly-inventory-reconciliation',
    cron: '0 4 1 * *',
    kind: 'orchestration',
    target: { orchestration_id: DANGLING },
  }),
  // A kind the console has never heard of, rendered as the controlplane's own
  // word - capitals and all - in a badge. 39 characters with no break
  // opportunity in it, because `kind` is a bare string on the wire and a
  // controlplane newer than the console can send anything.
  schedule({
    name: 'canary-probe',
    cron: '*/5 * * * *',
    kind: 'CanaryProbeFanoutWithProgressiveRollout',
    target: {},
  }),
]

const orchestrations: Orchestration[] = [
  {
    id: ORCH_ID,
    name: ORCHESTRATION,
    steps: [
      { name: 'drain', kind: 'run' },
      { name: 'rotate', kind: 'run' },
      { name: 'verify', kind: 'run' },
      { name: 'undrain', kind: 'run' },
    ],
    created_at: '2026-01-04T10:00:00Z',
    updated_at: '2026-08-30T11:20:00Z',
  } as unknown as Orchestration,
]

const agents: Agent[] = [
  {
    id: 'a-1',
    name: LONG.hostname,
    status: 'online',
    last_seen: '2026-09-14T08:20:00Z',
    organisation_id: 'org-1',
    facts: { role: 'edge', datacentre: 'eu-central-1' },
  },
  {
    id: 'a-2',
    name: 'db-primary-01.eu-central-1.prod.internal',
    status: 'online',
    last_seen: '2026-09-14T08:20:00Z',
    organisation_id: 'org-1',
    facts: { role: 'database', datacentre: 'eu-central-1' },
  },
] as unknown as Agent[]

// The args a run schedule really carries: keys an operator wrote, one value
// that is a long unbroken path and one that is a selector string.
const ARGS = {
  targets_file: '/etc/prometheus/file_sd/platform-observability-node-exporter.json',
  selector: LONG.selector,
  reload_timeout_seconds: 45,
  dry_run: false,
}

const list: Omit<PageCase, 'name' | 'width'> = {
  path: '/automation/schedules',
  component: SchedulesList,
  destinations: ['/schedules/$scheduleId'],
  seed: (client) => {
    client.setQueryData(scheduleKeys.all, schedules)
    client.setQueryData(orchestrationKeys.all, orchestrations)
  },
}

// The "your search excluded everything" row. The page's search is component
// state and JavaScript does not run in the harness, so the reading is rendered
// through the same ListBody the page hands it to, in the same card and table,
// with the page's own header row and colSpan.
function NoMatches() {
  return (
    <ListCard>
      <Table>
        <TableHeader>
          <TableRow className="border-b border-border hover:bg-transparent">
            <TableHead>name</TableHead>
            <TableHead>when</TableHead>
            <TableHead>fires</TableHead>
            <TableHead>last run</TableHead>
            <TableHead aria-hidden className="w-10" />
          </TableRow>
        </TableHeader>
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered
          colSpan={5}
          subject="schedules"
          empty={{ icon: CalendarClock, title: 'no schedules yet', hint: '' }}
        />
      </Table>
    </ListCard>
  )
}

// One detail case: the harness mounts `Mounted`, which is the page's own router
// built in `seed` after the cache is seeded.
function page(name: string, seedCache: (client: QueryClient) => void | Promise<void>) {
  let router: AnyRouter | undefined
  return {
    name,
    path: '/schedule',
    seed: async (client: QueryClient) => {
      await seedCache(client)
      router = await detailRouter()
    },
    component: () => (router ? <RouterProvider router={router} /> : null),
  } satisfies Omit<PageCase, 'width'>
}

// A loaded schedule, plus the orchestrations and the fleet the page reads to
// resolve what it fires and how many agents that reaches.
const loaded = (over: Partial<Schedule>) => (client: QueryClient) => {
  client.setQueryData(scheduleKeys.all, [schedule({ id: ID, ...over })])
  client.setQueryData(orchestrationKeys.all, orchestrations)
  client.setQueryData(agentKeys.all, agents)
}

const cases: Omit<PageCase, 'width'>[] = [
  { ...list, name: 'schedules' },
  { ...list, name: 'schedules-empty', seed: (c) => c.setQueryData(scheduleKeys.all, []) },
  {
    ...list,
    name: 'schedules-failed',
    seed: (c) =>
      c.prefetchQuery({
        queryKey: scheduleKeys.all,
        queryFn: () => Promise.reject(new Error('the request to the controlplane failed')),
      }),
  },
  { ...list, name: 'schedules-no-matches', component: NoMatches },
  page(
    'schedule-run',
    loaded({
      name: 'nightly-converge-of-every-edge-node-in-eu-central-1-production',
      cron: '30 6 * * 1-5',
      kind: 'run',
      target: {
        function: FUNCTION,
        batch: '25%',
        args: ARGS,
        selector: {
          requirements: [
            { fact: 'role', operator: 'equals', value: 'edge' },
            { fact: 'datacentre', operator: 'in', values: ['eu-central-1', 'eu-west-1'] },
            {
              fact: 'platform.observability.node_exporter.version',
              operator: 'matches',
              value: '1.8.*|1.9.*|2.0.0-rc*',
            },
          ],
        },
      },
      last_run_at: '2026-09-14T06:30:00Z',
    }),
  ),
  page(
    'schedule-orchestration',
    loaded({
      name: 'quarterly-edge-ingress-certificate-rotation',
      cron: '0 2 1 1,4,7,10 *',
      kind: 'orchestration',
      target: { orchestration_id: ORCH_ID, args: ARGS },
      last_run_at: '2026-07-01T02:00:00Z',
    }),
  ),
  page(
    'schedule-unknown-kind',
    loaded({
      name: 'canary-probe-fanout-eu-central-1',
      cron: '0 0 30 2 *',
      // 39 characters, capitalised, with no break opportunity in it: the widest
      // thing a kind can be, since `kind` is a bare string on the wire and a
      // controlplane newer than the console can send anything.
      kind: 'CanaryProbeFanoutWithProgressiveRollout',
      target: { orchestration_id: DANGLING },
    }),
  ),
  page('schedule-loading', () => {}),
  page('schedule-not-found', (c) => {
    c.setQueryData(scheduleKeys.all, [])
  }),
  page('schedule-failed', (c) =>
    c.prefetchQuery({
      queryKey: scheduleKeys.all,
      queryFn: () => Promise.reject(new Error('the request to the controlplane failed')),
    }),
  ),
]

describe('schedules layout', () => {
  it.each(
    cases.flatMap((c) => [
      [`${c.name}-desktop`, c, undefined],
      [`${c.name}-narrow`, c, 560],
    ]),
  )('writes %s', async (name, page, width) => {
    await writePage(
      {
        ...(page as Omit<PageCase, 'width'>),
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })
})

// ---------------------------------------------------------------------------
// Second pass: wrapping *quality*. The fixtures above are adversarial by
// design; these are the schedules a konfig.hcl really holds - `0 2 * * *`,
// `nightly-patch` - with one long row kept for contrast. The question is
// whether the `when` cell's three pieces of text (the phrase, the zone
// qualifier and the raw expression) each stay on one line, and whether the
// name column's min-w-64 is wider than any of these names need.
const typicalSchedules: Schedule[] = [
  schedule({
    name: 'nightly-patch',
    cron: '0 2 * * *',
    kind: 'run',
    target: { function: 'patch.apply' },
    last_run_at: '2026-09-14T02:00:00Z',
  }),
  schedule({
    name: 'web-tier-restart',
    cron: '0 4 * * 1',
    kind: 'orchestration',
    target: { orchestration_id: ORCH_ID },
    last_run_at: '2026-09-08T04:00:00Z',
  }),
  schedule({
    name: 'certificate-rotation',
    cron: '30 1 1 * *',
    kind: 'run',
    target: { function: 'tls.rotate' },
    last_run_at: '2026-09-01T01:30:00Z',
  }),
  schedule({
    name: 'inventory-sync',
    cron: '*/15 * * * *',
    kind: 'run',
    target: { function: 'inventory.reconcile' },
    last_run_at: '2026-09-14T08:15:00Z',
  }),
  // One long row, so the balance is judged with a pathological value present.
  schedule({
    name: 'nightly-converge-of-every-edge-node-in-eu-central-1-production',
    cron: '30 6 * * 1-5',
    kind: 'run',
    target: { function: FUNCTION },
    last_run_at: '2026-09-14T06:30:00Z',
  }),
]

const typicalList: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(scheduleKeys.all, typicalSchedules)
    client.setQueryData(orchestrationKeys.all, orchestrations)
  },
}

const typicalCases: Omit<PageCase, 'width'>[] = [
  { ...typicalList, name: 'schedules-typical' },
  page(
    'schedule-typical',
    loaded({
      name: 'nightly-patch',
      cron: '0 2 * * *',
      kind: 'run',
      target: {
        function: 'patch.apply',
        batch: '25%',
        args: { version: '1.24.0', reboot: false },
        selector: {
          requirements: [{ fact: 'role', operator: 'equals', value: 'web' }],
        },
      },
      last_run_at: '2026-09-14T02:00:00Z',
    }),
  ),
]

describe('schedules wrapping quality', () => {
  it.each(
    typicalCases.flatMap((c) => [
      [`${c.name}-desktop`, c, undefined],
      [`${c.name}-1024`, c, 1024],
    ]),
  )('writes %s', async (name, page, width) => {
    await writePage(
      {
        ...(page as Omit<PageCase, 'width'>),
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })
})

// The floors' own case: every row short, so min-w-64 on the name and min-w-52
// on `when` are the only things setting those two columns' widths. This is
// where an over-wide floor would show as a gap (§8 defect 6) rather than being
// hidden behind one long row's max-content.
const shortList: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(scheduleKeys.all, typicalSchedules.slice(0, 4))
    client.setQueryData(orchestrationKeys.all, orchestrations)
  },
}

describe('schedules floors against short rows', () => {
  it('writes schedules-short-desktop', async () => {
    await writePage({ ...shortList, name: 'schedules-short-desktop' }, OUT)
  })
})
