import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, ConvergeSummary } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { patchKeys } from '@/features/patch/queries'
import { View as AgentList } from '@/features/agents/views/View'

// Writes the fleet list to .html for a WebKit render. Not an assertion test:
// the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const host = (over: Partial<Agent>): Agent =>
  ({
    id: crypto.randomUUID(),
    name: LONG.hostname,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts: {},
    ...over,
  }) as Agent

const summary = (over: Partial<ConvergeSummary>): ConvergeSummary =>
  ({ changed: 0, managed: 0, not_applied: 0, converged_at: null, ...over }) as ConvergeSummary

// The facts a real edge host reports. The card renders `ip` and reads the three
// posture facts through PatchFlag; the rest are here because a long fact map is
// what the fleet actually sends and it is worth seeing that none of it leaks
// onto the row.
const FACTS = {
  ip: '2a02:26f0:1700:19::1b6f:4a5c',
  role: 'edge',
  environment: 'production',
  datacentre: 'eu-central-1',
} as const

// The three adversarial cards, which are the ones every render below has to
// contain: the biggest converge roll-up beside a patch flag and a long
// hostname, the longest hostname in the fleet, and a host with nothing on
// record at all.
const WORST: Agent[] = [
  host({ id: 'a1', facts: { ...FACTS, security_updates: '14', pending_updates: '37' } }),
  host({
    id: 'a4',
    name: 'observability-node-exporter-07.eu-central-1.prod.internal',
    facts: { ...FACTS, role: 'observability' },
  }),
  host({ id: 'a6', name: LONG.email, status: 'unreachable', facts: {} }),
]

// The rest of the fleet: the other two statuses, a short name so the same
// layout can be read both ways, and an "unchanged" reading.
const REST: Agent[] = [
  host({
    id: 'a2',
    name: 'db-primary-02.eu-central-1.prod.internal',
    status: 'unreachable',
    facts: { ...FACTS, role: 'database', reboot_required: 'true', pending_updates: '4' },
  }),
  host({ id: 'a3', name: 'build-01', status: 'offline', facts: { ip: '10.4.19.203' } }),
  host({ id: 'a5', name: 'edge-02', facts: { ip: '10.4.19.7' } }),
]

const summaries: Record<string, ConvergeSummary> = {
  a1: summary({ changed: 128, managed: 1044, not_applied: 37 }),
  a2: summary({ managed: 212 }),
  a3: summary({ changed: 3, managed: 96 }),
  a4: summary({ not_applied: 2, managed: 88 }),
  a5: summary({}),
  // a6 deliberately absent: "not converged", the one reading on this row worth
  // chasing.
}

// The reads every case shares. `withSummary` because the harness pins
// staleTime to Infinity: a seeded roll-up is fresh forever, so a rejecting
// prefetchQuery over the top of one is a no-op and the "convergence
// unavailable" case silently renders as the healthy one. It did, first time.
const seeds = (client: Parameters<NonNullable<PageCase['seed']>>[0], withSummary = true) => {
  client.setQueryData(fileKeys.gitSource, null)
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: true,
    inventoried_hosts: 6,
    total_hosts: 6,
    vulnerabilities: [],
  })
  if (withSummary) client.setQueryData(agentKeys.summary(), summaries)
}

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/agents',
  component: AgentList,
  // Every other `to` the page links at - the cards, and the flow panel above
  // them. An unresolved one throws into the router boundary and renders '',
  // which looks like a page with no clipping at all.
  destinations: ['/agents/$agentId', '/profiles', '/events', '/documentation'],
  seed: (client) => {
    seeds(client)
    client.setQueryData(agentKeys.all, [...WORST, ...REST])
  },
}

// qlmanage crops at roughly a square 1024 viewport, and a narrow container makes
// every card two or three lines tall - so the six-host fleet pushes the worst
// cards off the bottom of the image. The narrow renders carry the three worst
// hosts only, which is what there is to look at anyway.
const worst: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    seeds(client)
    client.setQueryData(agentKeys.all, WORST)
  },
}

// The converge roll-up failing, which is a separate read from the fleet: every
// card's right-hand block becomes the sentence "convergence unavailable"
// instead of counts, and FleetConvergence hides itself.
const convergeFailed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    seeds(client, false)
    client.setQueryData(agentKeys.all, WORST)
    await client.prefetchQuery({
      queryKey: agentKeys.summary(),
      queryFn: () => Promise.reject(new Error('the converge roll-up is unreachable')),
    })
  },
}

// The two panels that replace the list. An EmptyState has its own measure and
// wraps on its own terms, so it is rendered rather than reasoned about.
const empty: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    seeds(client)
    client.setQueryData(agentKeys.all, [])
  },
}

const failed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    seeds(client)
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

describe('agents list layout', () => {
  it.each([
    ['agents-desktop', base, undefined],
    ['agents-narrow', worst, 560],
    // 340 is not a breakpoint test (the harness narrows the container, not the
    // viewport) - it is the strictest content-overflow test there is, and it is
    // also the width the card really gets on a 375px handset once Layout's p-6
    // is taken off. The right-hand block is the thing being probed: it holds
    // "128 changed / 1044 managed / 37 not applied" and used to be shrink-0.
    ['agents-squeezed', worst, 340],
    ['agents-converge-failed', convergeFailed, undefined],
    ['agents-converge-failed-squeezed', convergeFailed, 340],
    ['agents-empty', empty, undefined],
    ['agents-empty-narrow', empty, 560],
    ['agents-empty-squeezed', empty, 340],
    ['agents-failed', failed, undefined],
    ['agents-failed-narrow', failed, 560],
    ['agents-failed-squeezed', failed, 340],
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
