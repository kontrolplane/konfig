import type { ReactElement } from 'react'
import { describe, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { writePage, LONG, type PageCase } from './harness'
import type {
  Agent,
  FleetEvent,
  GitSource,
  OrchestrationRun,
  Schedule,
  VulnerabilityReport,
} from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { patchKeys } from '@/features/patch/queries'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import { ListBody } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SectionCard } from '@/features/dashboard/components/SectionCard'
import { View as Dashboard } from '@/features/dashboard/views/View'

// Writes the dashboard to .html for a WebKit render. Not an assertion test: the
// output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Hostnames of the length the controlplane really hands back, because the two
// places this page can be distorted by one value are a donut legend (a fact
// string beside a fixed-size chart) and a converge lane label.
const HOSTS = [
  LONG.hostname,
  'db-primary-replica-03.eu-central-1.prod.internal',
  'k8s-worker-pool-b-0917.us-east-2.staging.internal',
  'bastion.ap-southeast-1.internal',
  'mail-relay-02.internal',
]

// Long, real os strings. This is what makes a legend label unbounded: `os` is a
// fact off the agent, so /etc/os-release's PRETTY_NAME arrives verbatim.
const SYSTEMS = [
  'Debian GNU/Linux 12 (bookworm)',
  'Red Hat Enterprise Linux 9.4 (Plow)',
  'Ubuntu 24.04.1 LTS (Noble Numbat)',
  'Microsoft Windows Server 2022 Datacenter',
  'Amazon Linux 2023.5.20240903',
  'SUSE Linux Enterprise Server 15 SP6',
]

const ARCHES = ['aarch64-unknown-linux-gnu', 'x86_64', 'armv7l', 'ppc64le', 'riscv64', 's390x']

const agent = (index: number): Agent =>
  ({
    id: `a-${index}`,
    name: HOSTS[index % HOSTS.length],
    status: index % 7 === 0 ? 'unreachable' : index % 5 === 0 ? 'offline' : 'online',
    last_seen: '2026-09-14T08:14:22Z',
    facts: {
      os: SYSTEMS[index % SYSTEMS.length],
      arch: ARCHES[index % ARCHES.length],
      pending_updates: '41',
      security_updates: index % 3 === 0 ? '17' : '0',
      reboot_required: 'true',
    },
    converged_sha: index % 4 === 0 ? '' : LONG.sha,
  }) as Agent

// Twelve hosts: enough that every donut has more categories than the five
// chart colours, which is the case the legend below it exists to carry.
const AGENTS: Agent[] = Array.from({ length: 12 }, (_, index) => agent(index))

// One failed converge per third host, so the failures tile and its banner are
// both non-zero.
const STATE_TASKS = AGENTS.filter((_, index) => index % 3 === 0).map((host) => ({
  agent_id: host.id,
  status: 'failed',
}))

const SOURCE = {
  id: 'gs-1',
  repo: 'kontrolplane/platform-configuration',
  branch: 'main',
  last_sha: LONG.sha,
} as GitSource

const VULNERABILITIES = {
  enabled: true,
  vulnerabilities: [],
  inventoried_hosts: 12,
  total_hosts: 12,
} as VulnerabilityReport

// Run and schedule names as they are declared in a konfig.hcl, which is where
// a name gets long: it is a path through the config repo, not a label.
const RUNS = [
  'nightly-security-patch-rollout-eu-central-1',
  'platform/observability/node-exporter-upgrade',
  'database-failover-drill-with-verification',
  'edge-tls-certificate-renewal',
  'rebuild-golden-image',
].map(
  (name, index) =>
    ({
      id: `r-${index}`,
      name,
      status: index % 3 === 0 ? 'failed' : index % 3 === 1 ? 'running' : 'succeeded',
      created_at: '2026-09-14T07:00:00Z',
    }) as OrchestrationRun,
)

const SCHEDULES = [
  ['weekly-security-patch-window-eu-central-1', '0 3 * * 0'],
  ['platform-observability-fact-refresh', '*/5 * * * *'],
  ['configuration-drift-reconciliation-sweep', '15 2,14 * * 1-5'],
  ['certificate-expiry-audit', '0 6 1 * *'],
  ['nightly-inventory-collection', '30 23 * * *'],
].map(
  ([name, cron], index) =>
    ({
      id: `s-${index}`,
      name,
      cron,
      kind: 'orchestration',
      last_run_at: index === 3 ? undefined : '2026-09-14T03:00:00Z',
    }) as Schedule,
)

const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/patch',
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/automation/schedules',
  '/events',
] as const

// A key that answers, and one that failed the way an unreachable controlplane
// leaves the cache - a rejecting prefetch rather than a hand-assembled
// lookalike, same as features/dashboard/panel-states.test.tsx.
const fail = (client: QueryClient, key: readonly unknown[]) =>
  client.prefetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error('unreachable')) })

// `skip` is what the mixed case leaves unseeded, and it has to be honoured
// here rather than undone afterwards: with `staleTime: Infinity` a rejecting
// prefetchQuery over a key that already holds data never runs its queryFn, so
// seeding first and failing after rendered a page with every panel populated.
const seedAll = (client: QueryClient, skip: readonly unknown[][] = []) => {
  const skipped = (key: readonly unknown[]) => skip.some((other) => same(other, key))
  const put = (key: readonly unknown[], data: unknown) => {
    if (!skipped(key)) client.setQueryData(key, data)
  }
  put(agentKeys.all, AGENTS)
  put(agentKeys.latestState(), STATE_TASKS)
  put(fileKeys.gitSource, SOURCE)
  put(orchestrationKeys.runs, RUNS)
  put(scheduleKeys.all, SCHEDULES)
  put(patchKeys.vulnerabilities(), VULNERABILITIES)
}

const same = (left: readonly unknown[], right: readonly unknown[]) =>
  left.join('/') === right.join('/')

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/',
  component: Dashboard,
  destinations: DESTINATIONS,
  seed: seedAll,
}

// Two panels failed and one pending, because a failure swaps a panel's body for
// a centred EmptyState and a pending one swaps it for a skeleton - both of which
// change the cell's intrinsic width and can reflow the grid around them. The
// runs panel is half of a two-column grid row, so its failure is the one that
// can distort a neighbour; the git source failure swaps a stat tile's number for
// an em dash and a different caption; schedules is left unseeded and pending.
const FAILED = [orchestrationKeys.runs, fileKeys.gitSource]

const mixed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    seedAll(client, [...FAILED, scheduleKeys.all])
    for (const key of FAILED) await fail(client, key)
  },
}

// The two whole-page branches, which are the page's only bare-`Card` +
// `EmptyState` call sites: a fleet of zero, and a fleet read that failed. Worth
// a render of their own now that `EmptyState` carries its own `px-6` - the card
// adds `py-16` and no `px-*`, so if the primitive's padding did not land the
// hint would sit against the border.
const fleetEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    seedAll(client, [agentKeys.all])
    client.setQueryData(agentKeys.all, [])
  },
}

const fleetError: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    seedAll(client, [agentKeys.all])
    await fail(client, agentKeys.all)
  },
}

// The two stream panels cannot be seeded: they read an EventSource from an
// effect, and the harness does not run JavaScript, so on the real page they
// always render their `connecting` state. Their loaded bodies are rebuilt here
// instead - the same SectionCard, the same Table, the same ConvergeTimeline,
// with the same classes as StreamPanels - so the content that only exists once
// a frame has arrived can still be looked at at a width.
const EVENTS: FleetEvent[] = [
  { category: 'state', name: 'result' },
  { category: 'organisation', name: 'member_role_updated' },
  { category: 'job', name: 'return' },
  { category: 'agent', name: 'deregistered' },
  { category: 'state', name: 'converge_dispatch_acknowledged' },
  { category: 'beacon', name: 'heartbeat' },
].map(
  (event, index) =>
    ({
      id: `e-${index}`,
      ...event,
      agent_id: index === 5 ? undefined : `a-${index}`,
      timestamp: '2026-09-14T08:14:22Z',
    }) as FleetEvent,
)

const MARKS: ConvergeMark[] = HOSTS.flatMap((host, lane) =>
  Array.from({ length: 6 }, (_, index) => ({
    id: `m-${lane}-${index}`,
    agent: host,
    time: new Date(Date.UTC(2026, 8, 14, 2 + index, 5 * lane)).toISOString(),
    changed: index % 3,
    failed: lane % 4 === 0 && index > 3 ? 2 : 0,
    skipped: 1,
    unchanged: 17,
  })),
)

function Streams() {
  return (
    <div className="space-y-6">
      <SectionCard title="converge activity" bleed={false}>
        <ConvergeTimeline marks={MARKS} emptyMessage="waiting for converge activity…" />
      </SectionCard>
      <SectionCard title="events" to="/events">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>time</TableHead>
              <TableHead>event</TableHead>
              <TableHead className="text-right">agent</TableHead>
            </TableRow>
          </TableHeader>
          <ListBody
            state={{ isPending: false, isError: false }}
            rows={EVENTS.length}
            colSpan={3}
            subject="events"
            empty={{ icon: undefined as never, title: 'waiting for events', hint: '' }}
          >
            {/* Kept class-for-class in step with EventsFeed's own row. It is a
                copy, and the drift that implies is the price of the panel being
                unmountable here at all - so when this render is used as
                evidence, it is evidence about these classes. */}
            {EVENTS.map((event, index) => (
              <TableRow key={event.id}>
                <TableCell className="tabular-nums text-muted-foreground">10:14:22</TableCell>
                <TableCell>
                  <Badge data-verbatim shape="block" variant="secondary">
                    {event.category}.{event.name}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-normal break-words text-right text-muted-foreground">
                  {event.agent_id ? HOSTS[index % HOSTS.length] : '-'}
                </TableCell>
              </TableRow>
            ))}
          </ListBody>
        </Table>
      </SectionCard>
    </div>
  )
}

// qlmanage's thumbnail is a 1300x1300 square of the *top* of the document, and
// this page is four of those tall - so the runs, schedules and events panels
// were off the bottom of every render until they were brought up into it. A
// negative top margin scrolls the page under the crop at full scale (the
// alternative, a transform scale of the whole page, paints all of it at once
// but at 7px type, which is not a render you can judge a clipped cell in).
const slice = (component: () => ReactElement | null, offset: number) =>
  function Slice() {
    return <div style={{ marginTop: -offset }}>{component()}</div>
  }

const OFFSETS = [0, 1150, 2300, 3450]

describe('dashboard layout', () => {
  it.each(
    (
      [
        ['dashboard-desktop', undefined, base],
        // The width the real shell gives this page at a 1024px viewport: the
        // sidebar is a fixed 16rem from 768px up, so the page container is
        // viewport - 256. Not a breakpoint test (§2 - sm:/lg: are on
        // regardless); it is the narrowest width at which the four-up stat band
        // and the two-up automation grid are really drawn.
        ['dashboard-lg', 768, base],
        ['dashboard-narrow', 560, base],
        ['dashboard-mixed-desktop', undefined, mixed],
        ['dashboard-mixed-narrow', 560, mixed],
      ] as const
    ).flatMap(([name, width, page]) =>
      OFFSETS.map(
        (offset) =>
          [
            `${name}-${offset}`,
            width,
            { ...page, component: slice(page.component, offset) },
          ] as const,
      ),
    ),
  )('writes %s', async (name, width, page) => {
    await writePage(
      { ...(page as PageCase), name: name as string, width: width as number | undefined },
      OUT,
    )
  })

  it.each(
    (
      [
        ['dashboard-empty-desktop', undefined, fleetEmpty],
        ['dashboard-empty-narrow', 560, fleetEmpty],
        ['dashboard-error-desktop', undefined, fleetError],
        ['dashboard-error-narrow', 560, fleetError],
      ] as const
    ).map(([name, width, page]) => [name, width, page] as const),
  )('writes %s', async (name, width, page) => {
    await writePage({ ...page, name: name as string, width: width as number | undefined }, OUT)
  })

  it.each([
    ['dashboard-streams-desktop', undefined],
    ['dashboard-streams-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        path: '/',
        component: Streams,
        destinations: DESTINATIONS,
        width: width as number | undefined,
      },
      OUT,
    )
  })
})
