import { describe, it } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import { writePage, LONG, type PageCase } from './harness'
import type { Account, Agent, ConvergeSummary, Profile } from '@/lib/api/types'
import { AuthContext } from '@/lib/auth-session'
import { agentDetailQuery, agentKeys, convergeSummaryQuery } from '@/features/agents/queries'
import { profileKeys } from '@/features/profiles/queries'
import { patchKeys } from '@/features/patch/queries'
import { Layout } from '@/features/agents/views/$agentId/Layout'
import { View } from '@/features/agents/views/$agentId/View'

// Writes the agent detail shell + overview to .html for a WebKit render. Not an
// assertion test: the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const AGENT_ID = '7f3c9a41-2e58-4d0b-9a6c-51b4e8d27f03'

// The header's "converge now" button is manager-only, and it reads the session
// through `useAuth` - so with no account the title row renders one action fewer
// than an operator sees, which is the wrong row to audit for crowding. The
// context is supplied directly rather than through AuthProvider: the provider
// derives its account from `document.cookie`, and planting a `document` on this
// renderer's globals is what makes @tanstack/router-core decide it is in a
// browser and reach for `window` (`isServer ?? typeof document === 'undefined'`)
// - which threw before either router could be built. One fake account is
// cheaper than one fake browser.
const SESSION = {
  account: { id: 'u-1', role: 'owner', email: LONG.email } as Account,
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

// One host, every field at the length the controlplane really produces. The
// hostname is the h1; the kernel is the 120-character system fact; role and
// environment are the two header chips; the eight unprefixed keys below are
// operator-defined and land in "custom facts", with long keys as well as long
// values because DetailRow's `dt` is as free to overflow as its `dd`.
const agent: Agent = {
  id: AGENT_ID,
  name: LONG.hostname,
  status: 'online',
  organisation_id: '3f1d8c02-9b47-4a6e-8d12-0c7a5e9b4f38',
  last_seen: '2026-09-14T07:58:12Z',
  facts: {
    hostname: LONG.hostname,
    ip: '10.4.19.203, fd00:4ac3:1b2e:0000:0000:0000:0000:0007, 192.168.128.44',
    os: 'linux',
    arch: 'amd64',
    cpus: '96',
    memory: '377.6 GiB',
    kernel:
      '6.8.0-1021-aws #23~22.04.1-Ubuntu SMP PREEMPT_DYNAMIC Wed Aug 20 14:02:11 UTC 2026 x86_64 GNU/Linux',
    distro: 'ubuntu',
    distro_version: '22.04.4 LTS (Jammy Jellyfish)',
    package_manager: 'apt',
    init: 'systemd',
    pending_updates: '214',
    security_updates: '37',
    reboot_required: 'true',
    role: 'edge-ingress-tls-termination',
    environment: 'production-eu-central-1-frankfurt',
    deployment_pipeline_stage: 'canary-wave-2-eu-central-1-frankfurt',
    observability_scrape_endpoint:
      'https://prometheus.eu-central-1.prod.internal:9090/api/v1/write',
    compliance_baseline_revision: 'cis-ubuntu-2204-level-1-v2.0.1-20260814',
    owning_team_escalation_contact: LONG.email,
    terraform_workspace_identifier: 'platform-edge-eu-central-1-production',
    kubernetes_node_pool_annotation: 'node.kubernetes.io/instance-type=c7i.24xlarge',
    backup_retention_policy_window: '35d-daily/12w-weekly/24m-monthly',
    last_hardening_run_commit: LONG.sha,
  },
} as Agent

// A big converge, so the band's converge cell holds three readings and four
// digits rather than the two-word "unchanged" a steady host renders.
const summary: ConvergeSummary = {
  changed: 118,
  managed: 12_847,
  not_applied: 1_487,
  converged_at: '2026-09-14T07:56:40Z',
}

const profile = {
  id: 'b1c2d3e4-0000-4000-8000-000000000001',
  name: LONG.module,
  priority: 120,
} as Profile

// Which answer the converge roll-up gives, since the three change the band's
// converge cell and can reflow the whole band: loaded, still in flight, and
// failed. `pending` is simply not seeded - no effects run in this renderer, so
// the query stays pending/idle rather than firing a request.
type Roll = 'loaded' | 'pending' | 'failed'

const seed =
  (roll: Roll) =>
  async (client: QueryClient): Promise<void> => {
    client.setQueryData(agentKeys.detail(AGENT_ID), agent)
    client.setQueryData(profileKeys.agentProfiles(AGENT_ID), [profile])
    // Patch on, so the packages tab is in the bar (five tabs, the widest the
    // nav ever is) and the band gets its patch cell.
    client.setQueryData(patchKeys.vulnerabilities(undefined), {
      enabled: true,
      inventoried_hosts: 1,
      total_hosts: 1,
      vulnerabilities: [],
    })

    if (roll === 'loaded') client.setQueryData(agentKeys.summary(), { [AGENT_ID]: summary })
    if (roll === 'failed') {
      await client.prefetchQuery({
        ...convergeSummaryQuery(),
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    }
  }

// The real route tree, not the harness's flat one. Two things need it: `useAgentId`
// reads `useParams({ from: '/app/agents/$agentId' })`, which is a strict lookup
// that only resolves under a route of that id, and Layout renders an `<Outlet />`
// - on a leaf match that is null, so the overview would simply be missing from a
// render of the shell. So the page handed to the harness is a router of its own,
// built and loaded here and mounted inside the harness's providers; AuthProvider
// wraps it because the header's converge button reads the session.
function page(name: string, width: number | undefined, roll: Roll): PageCase {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({
    getParentRoute: () => appRoute,
    path: '/agents/$agentId',
    component: Layout,
  })
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({ getParentRoute: () => appRoute, path: '/agents' }),
        createRoute({ getParentRoute: () => appRoute, path: '/profiles/$profileId' }),
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: '/', component: View }),
          createRoute({ getParentRoute: () => detailRoute, path: 'tasks' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'state' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'packages' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'settings' }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}`] }),
  })

  return {
    name,
    width,
    path: '/',
    seed: async (client) => {
      await seed(roll)(client)
      await inner.load()
    },
    component: () => (
      <AuthContext.Provider value={SESSION}>
        <RouterProvider router={inner} />
      </AuthContext.Provider>
    ),
  }
}

describe('agent detail layout', () => {
  it.each([
    ['agent-desktop', undefined, 'loaded'],
    ['agent-narrow', 560, 'loaded'],
    ['agent-tabs-360', 360, 'loaded'],
    ['agent-desktop-pending', undefined, 'pending'],
    ['agent-narrow-pending', 560, 'pending'],
    ['agent-desktop-failed', undefined, 'failed'],
    ['agent-narrow-failed', 560, 'failed'],
  ])('writes %s', async (name, width, roll) => {
    await writePage(page(name as string, width as number | undefined, roll as Roll), OUT)
  })
})
