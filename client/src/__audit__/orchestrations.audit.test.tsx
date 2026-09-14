import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Orchestration, OrchestrationRun, Schedule, Step } from '@/lib/api/types'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { agentKeys } from '@/features/agents/queries'
import { View as OrchestrationList } from '@/features/orchestrations/views/View'
import { View as OrchestrationDetail } from '@/features/orchestrations/views/Detail'
import { ListBody, ListCard, ListSearch } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Workflow } from 'lucide-react'

// Writes the orchestrations list and one orchestration's detail page to .html
// for a WebKit render. Not an assertion test: the output is looked at. See
// harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const step = (over: Partial<Step>): Step =>
  ({
    name: 'migrate-database-schema',
    function: 'command',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
    ...over,
  }) as Step

// An orchestration is a *sequence*, and the list renders the whole sequence in
// one cell - so the fixture that matters is the long chain, not the long name.
// Six steps at 20+ characters each is a real konfig.hcl: the migrate/restart
// pair the type's own doc comment uses, written out the way an operator names
// things.
const SIX_STEPS: Step[] = [
  step({ name: 'drain-edge-connections' }),
  step({ name: 'migrate-database-schema' }),
  step({ name: 'restart-application-servers' }),
  step({ name: 'warm-object-cache-shards' }),
  step({ name: 'verify-health-endpoints' }),
  step({ name: 'restore-edge-connections' }),
]

const orchestration = (over: Partial<Orchestration>): Orchestration =>
  ({
    id: crypto.randomUUID(),
    name: 'nightly-maintenance',
    steps: [step({})],
    created_at: '2026-09-01T02:00:00Z',
    updated_at: '2026-09-13T02:00:00Z',
    ...over,
  }) as Orchestration

const list: Orchestration[] = [
  orchestration({
    id: 'o1',
    name: 'rolling-deploy-web-tier-eu-central-1',
    steps: SIX_STEPS,
  }),
  orchestration({
    id: 'o2',
    name: 'patch-and-reboot',
    steps: [step({ name: 'patch' }), step({ name: 'reboot' })],
  }),
  orchestration({ id: 'o3', name: 'rotate-tls', steps: [step({ name: 'rotate-tls-material' })] }),
  // No steps: the "no steps declared" sentence, which is its own reading.
  orchestration({ id: 'o4', name: 'placeholder-workflow', steps: [] }),
  orchestration({
    id: 'o5',
    name: 'observability-node-exporter-rollout',
    steps: [
      step({ name: 'stage-node-exporter-package' }),
      step({ name: 'converge-observability-profile' }),
      step({ name: 'confirm-scrape-targets' }),
    ],
  }),
]

const runs: OrchestrationRun[] = [
  {
    id: 'r1',
    orchestration_id: 'o1',
    name: 'rolling-deploy-web-tier-eu-central-1',
    status: 'failed',
    steps: [],
    created_at: '2026-09-14T06:12:00Z',
    updated_at: '2026-09-14T06:19:00Z',
  },
  {
    id: 'r2',
    orchestration_id: 'o1',
    name: 'rolling-deploy-web-tier-eu-central-1',
    status: 'succeeded',
    steps: [],
    created_at: '2026-09-13T06:12:00Z',
    updated_at: '2026-09-13T06:19:00Z',
  },
  {
    id: 'r3',
    orchestration_id: 'o2',
    name: 'patch-and-reboot',
    status: 'running',
    steps: [],
    created_at: '2026-09-14T07:40:00Z',
    updated_at: '2026-09-14T07:41:00Z',
  },
  {
    id: 'r4',
    orchestration_id: 'o5',
    name: 'observability-node-exporter-rollout',
    status: 'succeeded',
    steps: [],
    created_at: '2026-09-12T01:00:00Z',
    updated_at: '2026-09-12T01:04:00Z',
  },
]

const listBase: Omit<PageCase, 'name' | 'width'> = {
  path: '/orchestrations',
  component: OrchestrationList,
  destinations: ['/orchestrations/$orchestrationId'],
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, list)
    client.setQueryData(orchestrationKeys.runs, runs)
  },
}

const listEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...listBase,
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, [])
    client.setQueryData(orchestrationKeys.runs, [])
  },
}

// The no-matches reading needs a non-empty search, and `search` is the page's
// own useState - unreachable from outside and unsettable without JS. So this
// case rebuilds the page's table chrome around the real ListBody with
// `filtered` and no rows, which is exactly the branch the page reaches. Not the
// page itself, and reported as such: what it proves is that the row the page's
// own colSpan produces wraps rather than clips.
function NoMatches() {
  return (
    <div>
      <ListSearch value="rolling" onChange={() => {}} placeholder="search orchestrations" />
      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>steps, in order</TableHead>
              <TableHead className="text-right">steps</TableHead>
              <TableHead>last run</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <ListBody
            state={{ isPending: false, isError: false }}
            rows={0}
            filtered
            colSpan={5}
            subject="orchestrations"
            empty={{ icon: Workflow, title: 'no orchestrations yet', hint: '' }}
          />
        </Table>
      </ListCard>
    </div>
  )
}

const listNoMatches: Omit<PageCase, 'name' | 'width'> = {
  ...listBase,
  component: NoMatches,
}

const listFailed: Omit<PageCase, 'name' | 'width'> = {
  ...listBase,
  seed: async (client) => {
    client.setQueryData(orchestrationKeys.runs, [])
    await client.prefetchQuery({
      queryKey: orchestrationKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// The detail fixture: six steps covering every branch on the page at once - a
// long name, a long function, a long selector, a batch percentage, a health
// gate, an unrecognised function, and a `require` naming two other long step
// names.
const DETAIL_STEPS: Step[] = [
  step({
    name: 'drain-edge-connections-eu-central-1',
    function: 'command',
    selector: {
      requirements: [
        { fact: 'role', operator: 'equals', value: 'edge' },
        { fact: 'environment', operator: 'equals', value: 'production' },
        { fact: 'datacentre', operator: 'equals', value: 'eu-central-1' },
      ],
    },
    batch: '25%',
    wait: { for: 'online', timeout: '15m' },
  }),
  step({
    // The longest name a konfig.hcl really declares, because the h3 heading it
    // lands in is the one place this page names the step: at 23 characters the
    // heading's `truncate` never fired and the render read as clean.
    name: 'migrate-database-schema-and-seed-reference-data-eu-central-1-production',
    // A long, fully-qualified function name: one unbroken token in the wide
    // column, which is the case the break-all on it was written for.
    function: 'platform.database.migrate_schema_with_backfill',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'database' }] },
    wait: { for: 'converged' },
  }),
  step({
    name: 'restart-application-servers',
    function: 'service',
    // The 60-char unbroken selector token from LONG.
    selector: {
      requirements: [
        { fact: 'kubernetes.io/node-role.konfig.internal/application-tier', operator: 'exists' },
        { fact: 'environment', operator: 'in', values: ['production', 'staging'] },
      ],
    },
    batch: '10%',
    wait: { for: 'converged', timeout: '20m' },
    require: [
      'drain-edge-connections-eu-central-1',
      'migrate-database-schema-and-seed-reference-data-eu-central-1-production',
    ],
  }),
  step({
    name: 'warm-object-cache-shards',
    // Not in FLEET_FUNCTIONS: the warning sentence, which names every function
    // the console knows and is the longest prose on the page.
    function: 'cache_warm_object_shards',
    selector: { requirements: [{ fact: 'role', operator: 'matches', value: 'cache-*' }] },
    batch: '3',
    // Not in WAIT_TARGETS either: the second warning sentence.
    wait: { for: 'scrape-target-healthy' },
    continue_on_failure: true,
  }),
  step({
    name: 'verify-health-endpoints',
    function: 'query',
    // No requirements: the "every agent" blast-radius badge.
    selector: { requirements: [] },
    require: ['restart-application-servers'],
  }),
  step({
    name: 'restore-edge-connections',
    // Empty: the destructive "no function set" reading.
    function: '',
    selector: { requirements: [{ fact: 'role', operator: 'equals' }] },
    // Names a step that does not exist and a step that runs later: both
    // dead-config warnings, against long names.
    require: ['drain-edge-connections-eu-central-2', 'observability-scrape-confirmation'],
  }),
]

// The harness mounts the page at `path` and navigates to that same string, so a
// detail page cannot be given a route pattern and a URL that differ: with
// `path: '/orchestrations/$orchestrationId'` the history entry is the literal
// '$orchestrationId', which TanStack matches against nothing at all and the
// whole render came back empty. With a static `path: '/orchestrations/o1'` the
// match has no params, so `useParams` yields undefined - which is the id this
// page actually looks up. Seeding the fixture under that id is what makes the
// detail case render the orchestration instead of the 404 panel. Reported
// rather than fixed: the harness is shared and not mine to change.
const DETAIL_ID = undefined as unknown as string

const detail: Orchestration = orchestration({
  id: DETAIL_ID,
  name: 'rolling-deploy-web-tier-eu-central-1',
  steps: DETAIL_STEPS,
})

const detailRuns: OrchestrationRun[] = runs.map((r) => ({ ...r, orchestration_id: DETAIL_ID }))

const schedules: Schedule[] = [
  {
    id: 's1',
    name: 'nightly-maintenance-window-eu-central-1',
    cron: '0 2 * * *',
    kind: 'orchestration',
    target: { orchestration_id: DETAIL_ID },
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-09-01T00:00:00Z',
  } as Schedule,
  {
    id: 's2',
    name: 'weekend-catchup',
    // Not describable by describeCron, so the raw expression is shown.
    cron: '17 3 */2 * 1-5',
    kind: 'orchestration',
    target: { orchestration_id: DETAIL_ID },
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-09-01T00:00:00Z',
  } as Schedule,
]

const fleet = [
  {
    id: 'a1',
    name: LONG.hostname,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts: {
      role: 'edge',
      environment: 'production',
      datacentre: 'eu-central-1',
      'kubernetes.io/node-role.konfig.internal/application-tier': 'true',
    },
  },
  {
    id: 'a2',
    name: 'db-primary-02.eu-central-1.prod.internal',
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts: { role: 'database', environment: 'production' },
  },
]

const detailBase: Omit<PageCase, 'name' | 'width'> = {
  path: '/orchestrations/o1',
  component: OrchestrationDetail,
  destinations: [
    '/automation/orchestrations',
    '/orchestration-runs',
    '/orchestration-runs/$runId',
    '/schedules/$scheduleId',
  ],
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, [detail])
    client.setQueryData(orchestrationKeys.runs, detailRuns)
    client.setQueryData(scheduleKeys.all, schedules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

// Loading: nothing seeded at all, so every one of the four queries is pending
// and the page is DetailStates' skeleton.
const detailLoading: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: undefined,
}

// 404: the list answered, and it holds no orchestration under this route's id.
const detailMissing: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, [{ ...detail, id: 'some-other-id' }])
    client.setQueryData(orchestrationKeys.runs, [])
    client.setQueryData(scheduleKeys.all, [])
    client.setQueryData(agentKeys.all, [])
  },
}

const detailFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: async (client) => {
    await client.prefetchQuery({
      queryKey: orchestrationKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// The orchestration loaded but its three neighbouring queries failed: the
// per-panel failure readings, which is the normal case on a page reading four
// endpoints.
const detailPanelsFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: async (client) => {
    client.setQueryData(orchestrationKeys.all, [detail])
    for (const key of [orchestrationKeys.runs, scheduleKeys.all, agentKeys.all]) {
      await client.prefetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    }
  },
}

// qlmanage writes a square 1300px thumbnail and crops whatever falls below it,
// and six step cards do not fit. So the last three steps get a case of their own
// - same fixtures, same page, the tail at the top of the frame. It is the only
// way to look at the "no function set" card and its two dead-`require`
// warnings, which are the readings most likely to be long.
const detailTail: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, [{ ...detail, steps: DETAIL_STEPS.slice(3) }])
    client.setQueryData(orchestrationKeys.runs, detailRuns)
    client.setQueryData(scheduleKeys.all, schedules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

describe('orchestrations layout', () => {
  it.each([
    ['orch-list-desktop', listBase, undefined],
    ['orch-list-narrow', listBase, 560],
    ['orch-list-empty', listEmpty, undefined],
    ['orch-list-empty-narrow', listEmpty, 560],
    ['orch-list-failed', listFailed, undefined],
    ['orch-list-failed-narrow', listFailed, 560],
    ['orch-list-nomatches', listNoMatches, undefined],
    ['orch-detail-desktop', detailBase, undefined],
    ['orch-detail-narrow', detailBase, 560],
    ['orch-detail-tail', detailTail, undefined],
    ['orch-detail-tail-narrow', detailTail, 560],
    ['orch-detail-loading', detailLoading, undefined],
    ['orch-detail-missing', detailMissing, undefined],
    ['orch-detail-failed', detailFailed, undefined],
    ['orch-detail-panels-failed', detailPanelsFailed, undefined],
    ['orch-detail-panels-failed-narrow', detailPanelsFailed, 560],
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
})

// ---------------------------------------------------------------------------
// Second pass: wrapping *quality*. The fixtures above are adversarial by
// design; these are the orchestrations a konfig.hcl really holds - short
// hyphenated step names in a short chain - with one long-chain row kept for
// contrast. The list question is whether a typical name and a typical chain
// each stay on one line; the detail question is whether a typical step `h3`
// (now min-w-32 break-words, was truncate) stays on one line and whether the
// stacked "triggered by" row reads right against a short schedule name.
const typicalList: Orchestration[] = [
  orchestration({
    id: 'y1',
    name: 'web-tier-restart',
    steps: [step({ name: 'drain' }), step({ name: 'restart' }), step({ name: 'verify' })],
  }),
  orchestration({
    id: 'y2',
    name: 'nightly-patch',
    steps: [step({ name: 'patch' }), step({ name: 'reboot' })],
  }),
  orchestration({
    id: 'y3',
    name: 'rotate-tls',
    steps: [step({ name: 'rotate' }), step({ name: 'reload' })],
  }),
  orchestration({
    id: 'y4',
    name: 'observability',
    steps: [step({ name: 'stage' }), step({ name: 'converge' }), step({ name: 'confirm' })],
  }),
  // One long row, so the balance is judged with a pathological chain present.
  orchestration({
    id: 'y5',
    name: 'rolling-deploy-web-tier-eu-central-1',
    steps: SIX_STEPS,
  }),
]

const typicalRuns: OrchestrationRun[] = [
  {
    id: 'y1r1',
    orchestration_id: 'y1',
    name: 'web-tier-restart',
    status: 'succeeded',
    steps: [],
    created_at: '2026-09-14T04:00:00Z',
    updated_at: '2026-09-14T04:06:00Z',
  },
  {
    id: 'y2r1',
    orchestration_id: 'y2',
    name: 'nightly-patch',
    status: 'succeeded',
    steps: [],
    created_at: '2026-09-14T02:00:00Z',
    updated_at: '2026-09-14T02:11:00Z',
  },
]

const listTypical: Omit<PageCase, 'name' | 'width'> = {
  ...listBase,
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, typicalList)
    client.setQueryData(orchestrationKeys.runs, typicalRuns)
  },
}

// A typical definition: three short steps, a `role=web` selector, a known
// function, one short `require` and one short wait target.
const TYPICAL_STEPS: Step[] = [
  step({
    name: 'drain',
    function: 'command',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
    batch: '25%',
    wait: { for: 'online', timeout: '5m' },
  }),
  step({
    name: 'restart',
    function: 'service',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
    require: ['drain'],
    wait: { for: 'converged' },
  }),
  step({
    name: 'verify',
    function: 'query',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
    require: ['restart'],
  }),
]

const detailTypical: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(orchestrationKeys.all, [
      orchestration({ id: DETAIL_ID, name: 'web-tier-restart', steps: TYPICAL_STEPS }),
    ])
    client.setQueryData(
      orchestrationKeys.runs,
      typicalRuns.map((r) => ({ ...r, orchestration_id: DETAIL_ID })),
    )
    client.setQueryData(scheduleKeys.all, [
      {
        id: 'ys1',
        name: 'nightly-patch',
        cron: '0 2 * * *',
        kind: 'orchestration',
        target: { orchestration_id: DETAIL_ID },
        created_at: '2026-08-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
      } as Schedule,
    ])
    client.setQueryData(agentKeys.all, [
      {
        id: 'ya1',
        name: 'web-01',
        status: 'online',
        last_seen: '2026-09-14T08:14:22Z',
        organisation_id: '00000000-0000-0000-0000-000000000000',
        facts: { role: 'web', environment: 'production' },
      },
      {
        id: 'ya2',
        name: 'web-02',
        status: 'online',
        last_seen: '2026-09-14T08:14:22Z',
        organisation_id: '00000000-0000-0000-0000-000000000000',
        facts: { role: 'web', environment: 'production' },
      },
    ])
  },
}

describe('orchestrations wrapping quality', () => {
  it.each([
    ['orch-list-typical-desktop', listTypical, undefined],
    ['orch-list-typical-1024', listTypical, 1024],
    ['orch-detail-typical-desktop', detailTypical, undefined],
    ['orch-detail-typical-1024', detailTypical, 1024],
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
})
