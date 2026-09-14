import type { ReactElement } from 'react'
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
import type {
  Account,
  Agent,
  ConvergeSummary,
  DesiredState,
  InstalledPackage,
  Profile,
  ResourceOutcome,
  ResourceSource,
  Vulnerability,
  VulnerabilityReport,
} from '@/lib/api/types'
import { AuthContext } from '@/lib/auth-session'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { profileKeys } from '@/features/profiles/queries'
import { patchKeys } from '@/features/patch/queries'
import { View as AgentList } from '@/features/agents/views/View'
import { Layout as AgentLayout } from '@/features/agents/views/$agentId/Layout'
import { View as AgentOverview } from '@/features/agents/views/$agentId/View'
import { View as StateTab } from '@/features/agents/views/$agentId/state/View'
import { View as PackagesTab } from '@/features/agents/views/$agentId/packages/View'
import { View as Patch } from '@/features/patch/views/View'
import { StateReport } from '@/features/agents/components/StateReport'

// §8, the second pass, for the fleet surfaces: the same five pages the clipping
// pass covered - the agents list, the agent shell + overview, the state and
// packages tabs, and patch - seeded with the content an operator *actually* has.
//
// The sibling audit files for these pages are adversarial by design (a
// 109-character templated path, a 45-character profile name, a 40-character
// verdict the console cannot read) and they proved the fallbacks work. They
// cannot answer the opposite question, which is this one: does a typical row
// still sit on one line at the width an operator uses.
//
// So nothing below is long except one row per surface, kept for contrast.
//
// Judged at `width: undefined` only. Probed: at this viewport a `width: 1024`
// container renders byte-identical to the natural one (the page container is
// `w-full` inside a ~1024px viewport, so 1024 *is* the natural width), so the
// second data point §8 offers is the same picture. 560 is deliberately absent -
// harness.tsx §2 makes it desktop layout squeezed thin rather than a viewport,
// and wrapping there is the fallback doing its job.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const AGENT_ID = '7f3c9a41-2e58-4d0b-9a6c-51b4e8d27f03'

// Typical, per §8: two short hostnames, one dotted one, and one long host at the
// end of the list so both readings are on screen together.
const FACTS = { ip: '10.4.19.7', role: 'web', environment: 'production' } as const

const host = (id: string, name: string, over: Partial<Agent> = {}): Agent =>
  ({
    id,
    name,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts: FACTS,
    ...over,
  }) as Agent

const FLEET: Agent[] = [
  host('a1', 'web-01'),
  host('a2', 'db-02.eu-west-1', { facts: { ...FACTS, role: 'database' } }),
  host('a3', 'cache-03', { status: 'offline' }),
  host('a4', 'web-02', { facts: { ...FACTS, security_updates: '2', pending_updates: '9' } }),
  // The one long row, for contrast.
  host('a5', 'web-edge-07.eu-central-1.prod.internal', { status: 'unreachable' }),
]

const summary = (over: Partial<ConvergeSummary>): ConvergeSummary =>
  ({ changed: 0, managed: 0, not_applied: 0, converged_at: null, ...over }) as ConvergeSummary

// A steady fleet: two digits, not the four the adversarial fixture uses, because
// the width of the card's right-hand block is what decides whether the hostname
// beside it has room for one line.
const SUMMARIES: Record<string, ConvergeSummary> = {
  a1: summary({ changed: 2, managed: 41 }),
  a2: summary({ managed: 38 }),
  a3: summary({ changed: 1, managed: 29 }),
  a4: summary({ managed: 41, not_applied: 1 }),
  a5: summary({ managed: 33 }),
}

const REPORT_ON: VulnerabilityReport = {
  enabled: true,
  inventoried_hosts: FLEET.length,
  total_hosts: FLEET.length,
  vulnerabilities: [],
} as VulnerabilityReport

const fleetSeed = (client: QueryClient) => {
  client.setQueryData(fileKeys.gitSource, null)
  client.setQueryData(patchKeys.vulnerabilities(undefined), REPORT_ON)
  client.setQueryData(agentKeys.summary(), SUMMARIES)
  client.setQueryData(agentKeys.all, FLEET)
}

// ---------------------------------------------------------------- agent detail

// The facts a normally provisioned host reports, at the lengths they really
// have. No 100-character kernel string: the overview's fact rows are `dt`/`dd`
// pairs and the question here is whether a normal value stays on the `dd`'s one
// line.
const AGENT: Agent = {
  id: AGENT_ID,
  name: 'web-01',
  status: 'online',
  organisation_id: '3f1d8c02-9b47-4a6e-8d12-0c7a5e9b4f38',
  last_seen: '2026-09-14T07:58:12Z',
  facts: {
    hostname: 'web-01',
    ip: '10.4.19.7',
    os: 'linux',
    arch: 'amd64',
    cpus: '8',
    memory: '31.3 GiB',
    kernel: '6.8.0-45-generic',
    distro: 'ubuntu',
    distro_version: '24.04.1 LTS',
    package_manager: 'apt',
    init: 'systemd',
    pending_updates: '9',
    security_updates: '2',
    reboot_required: 'false',
    role: 'web',
    environment: 'production',
    datacentre: 'eu-west-1',
    owner: 'platform',
  },
} as Agent

const AGENT_SUMMARY: ConvergeSummary = {
  changed: 2,
  managed: 41,
  not_applied: 0,
  converged_at: '2026-09-14T07:56:40Z',
}

const PROFILE = { id: 'p-1', name: 'web-tier', priority: 100 } as Profile

const SESSION = {
  account: { id: 'u-1', role: 'owner', email: 'ops@kontrolplane.example' } as Account,
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

function detailPage(name: string): PageCase {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({
    getParentRoute: () => appRoute,
    path: '/agents/$agentId',
    component: AgentLayout,
  })
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({ getParentRoute: () => appRoute, path: '/agents' }),
        createRoute({ getParentRoute: () => appRoute, path: '/profiles/$profileId' }),
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: '/', component: AgentOverview }),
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
    path: '/',
    seed: async (client) => {
      client.setQueryData(agentKeys.detail(AGENT_ID), AGENT)
      client.setQueryData(profileKeys.agentProfiles(AGENT_ID), [PROFILE])
      client.setQueryData(patchKeys.vulnerabilities(undefined), REPORT_ON)
      client.setQueryData(agentKeys.summary(), { [AGENT_ID]: AGENT_SUMMARY })
      await inner.load()
    },
    component: () => (
      <AuthContext.Provider value={SESSION}>
        <RouterProvider router={inner} />
      </AuthContext.Provider>
    ),
  }
}

// ------------------------------------------------------------------ state tab

const profileSource = (n: string): ResourceSource => ({ origin: 'profile', profile_name: n })
const moduleSource = (m: string, p: string): ResourceSource => ({
  origin: 'module',
  module_name: m,
  profile_name: p,
})

// §8's paths and names, plus one long resource at the end of the files section
// for contrast.
const LONG_FILE = '/etc/traefik/dynamic/middlewares-ratelimit-web-edge-07.yml'

const STATE = {
  files: [
    { name: '/etc/traefik/traefik.yml', path: '/etc/traefik/traefik.yml', mode: '0644' },
    { name: 'profiles/web.hcl', path: '/srv/konfig/profiles/web.hcl', mode: '0644' },
    { name: 'modules/nginx/main.hcl', path: '/srv/konfig/modules/nginx/main.hcl', mode: '0644' },
    { name: LONG_FILE, path: LONG_FILE, mode: '0640', owner: 'traefik' },
  ],
  packages: [
    { name: 'nginx', ensure: 'present', version: '1.24.0' },
    { name: 'openssl', ensure: 'present', version: '3.0.13' },
    { name: 'python3', ensure: 'present', version: '3.7.13' },
  ],
  services: [{ name: 'nginx', ensure: 'running', enabled: true }],
  commands: [{ name: 'reload-nginx', run: 'systemctl reload nginx' }],
  users: [],
  groups: [],
  crons: [],
  gits: [],
  archives: [],
  sysctls: [],
  mounts: [],
  kernel_modules: [],
  lines: [],
  blocks: [],
  pkgrepos: [],
  systemd_units: [],
  beacons: [],
  sources: {
    'file./etc/traefik/traefik.yml': profileSource('web-tier'),
    'file.profiles/web.hcl': profileSource('base'),
    'file.modules/nginx/main.hcl': moduleSource('nginx', 'web-tier'),
    [`file.${LONG_FILE}`]: profileSource('observability'),
    'package.nginx': profileSource('web-tier'),
    'package.openssl': profileSource('base'),
    'package.python3': { origin: 'manual' },
    'service.nginx': profileSource('web-tier'),
    'cmd.reload-nginx': moduleSource('nginx', 'web-tier'),
  } as Record<string, ResourceSource>,
  outcomes: {
    'file./etc/traefik/traefik.yml': 'applied',
    'file.profiles/web.hcl': 'unchanged',
    'file.modules/nginx/main.hcl': 'unchanged',
    [`file.${LONG_FILE}`]: 'applied',
    'package.nginx': 'unchanged',
    'package.openssl': 'applied',
    'package.python3': 'unchanged',
    'service.nginx': 'unchanged',
    'cmd.reload-nginx': 'skipped',
  } as Record<string, ResourceOutcome>,
  converged_at: '2026-09-14T08:14:22Z',
  converged_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  source_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  orphans: [
    { id: 'file./etc/nginx/conf.d/legacy.conf', kind: 'file', orphaned_at: '2026-09-01T11:02:00Z' },
    { id: 'cmd.rotate-certificates', kind: 'cmd' },
  ],
} as unknown as DesiredState

// The tail of the same document, so the orphans card is on screen rather than
// below qlmanage's 1300px crop.
const STATE_TAIL = { ...STATE, files: [], packages: [] } as unknown as DesiredState

function stateRouter(): Promise<AnyRouter> {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: 'state', component: StateTab }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/state`] }),
  })
  return router.load().then(() => router as AnyRouter)
}

function statePage(name: string, doc: DesiredState): PageCase {
  let router: AnyRouter | undefined
  return {
    name,
    path: '/state',
    destinations: ['/agents', '/documentation'],
    seed: async (client) => {
      client.setQueryData(agentKeys.state(AGENT_ID), doc)
      router = await stateRouter()
    },
    component: () => (router ? <RouterProvider router={router} /> : null),
  }
}

// --------------------------------------------------------------- packages tab

const pkg = (name: string, version: string, ecosystem: string): InstalledPackage => ({
  package: name,
  version,
  ecosystem,
})

// A normal apt inventory: short names, short versions, one backport-suffixed
// kernel image at the end for contrast. §8's question for this table is the name
// column, which came off `RowFill` in the clipping pass.
const PACKAGES: InstalledPackage[] = [
  pkg('nginx', '1.24.0', 'Ubuntu:24.04'),
  pkg('openssl', '3.0.13', 'Ubuntu:24.04'),
  pkg('curl', '8.5.0', 'Ubuntu:24.04'),
  pkg('python3', '3.7.13', 'Ubuntu:24.04'),
  pkg('systemd', '255.4', 'Ubuntu:24.04'),
  pkg('ca-certificates', '20240203', 'Ubuntu:24.04'),
  pkg('traefik', '3.1.4', 'Debian:12'),
  pkg('linux-image-6.8.0-45-generic', '6.8.0-45.45~24.04.1', 'Ubuntu:24.04'),
]

function packagesPage(name: string): PageCase {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const tabRoute = createRoute({
    getParentRoute: () => detailRoute,
    path: 'packages',
    component: PackagesTab as () => ReactElement | null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([detailRoute.addChildren([tabRoute])]),
      createRoute({ getParentRoute: () => rootRoute, path: '/patch' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/packages`] }),
  })
  return {
    name,
    path: '/',
    component: () => <RouterProvider router={router} />,
    seed: async (client) => {
      client.setQueryData(patchKeys.vulnerabilities(undefined), REPORT_ON)
      client.setQueryData(patchKeys.inventory(AGENT_ID), PACKAGES)
      await router.load()
    },
  }
}

// --------------------------------------------------------------------- patch

const patchHost = (name: string, facts: Record<string, string>): Agent =>
  host(name, name, { facts: { ...FACTS, ...facts } })

const PATCH_FLEET: Agent[] = [
  patchHost('web-01', { pending_updates: '9', security_updates: '2', reboot_required: 'false' }),
  patchHost('db-02.eu-west-1', {
    pending_updates: '4',
    security_updates: '0',
    reboot_required: 'true',
  }),
  patchHost('cache-03', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
  patchHost('web-edge-07.eu-central-1.prod.internal', {
    pending_updates: '12',
    security_updates: '3',
    reboot_required: 'false',
  }),
]

const ADVISORIES: Vulnerability[] = [
  {
    id: 'CVE-2026-21984',
    aliases: ['CVE-2026-21984'],
    severity: 'HIGH',
    summary: 'A denial of service in the zlib inflate routine.',
    ecosystem: 'Ubuntu:24.04',
    package: 'zlib1g',
    version: '1.3.dfsg-3',
    agents: ['web-01'],
  } as Vulnerability,
  {
    id: 'CVE-2026-4711',
    aliases: ['CVE-2026-4711'],
    severity: 'MODERATE',
    summary: 'Out-of-bounds read in the ASN.1 template parser.',
    ecosystem: 'Ubuntu:24.04',
    package: 'openssl',
    version: '3.0.13',
    agents: ['web-01', 'db-02.eu-west-1'],
  } as Vulnerability,
  {
    id: 'CVE-2026-1015',
    aliases: ['CVE-2026-1015'],
    severity: 'LOW',
    summary: 'Integer overflow in the PNG decoder.',
    ecosystem: 'Debian:12',
    package: 'libpng16-16',
    version: '1.6.39-2',
    agents: ['web-edge-07.eu-central-1.prod.internal'],
  } as Vulnerability,
]

const patchPage: Omit<PageCase, 'name'> = {
  path: '/patch',
  component: Patch,
  destinations: ['/agents', '/agents/$agentId', '/jobs', '/automation', '/documentation'],
  seed: (client) => {
    client.setQueryData(patchKeys.vulnerabilities(undefined), {
      enabled: true,
      source: 'https://api.osv.dev',
      inventoried_hosts: PATCH_FLEET.length,
      total_hosts: PATCH_FLEET.length,
      oldest_collected: '2026-09-13T04:00:00Z',
      vulnerabilities: ADVISORIES,
    } as VulnerabilityReport)
    client.setQueryData(agentKeys.all, PATCH_FLEET)
  },
}

// ---------------------------------------------------------------- the report

// The converge report a steady host actually produces: four resource lines,
// three of them our own one-word verdicts, one short failure reason. The
// component holds two of the `wrap-anywhere` sites §8 flags, and both of them
// are on the verdict badge - so the question here is whether a badge reading
// `unchanged` or `failed` is left alone, which is the only thing an operator
// ever sees in it.
const REPORT = [
  'summary: 1 changed, 1 failed, 2 unchanged',
  'file./etc/traefik/traefik.yml: would change',
  '@@ -1,3 +1,3 @@',
  '-  average: 100',
  '+  average: 400',
  'package.nginx: failed (apt-get install -y nginx=1.24.0: exit status 100)',
  'service.nginx: skipped (require package.nginx failed)',
  'file.profiles/web.hcl: unchanged (only_if)',
].join('\n')

function Report() {
  return <StateReport text={REPORT} headline="1 of 4 resource(s) failed" tone="failed" />
}

// --------------------------------------------------------------------- cases

const cases: PageCase[] = [
  {
    name: 'wf-agents',
    path: '/agents',
    component: AgentList,
    destinations: ['/agents/$agentId', '/profiles', '/events', '/documentation'],
    seed: fleetSeed,
  },
  detailPage('wf-agent'),
  statePage('wf-state', STATE),
  statePage('wf-state-tail', STATE_TAIL),
  packagesPage('wf-packages'),
  { ...patchPage, name: 'wf-patch' },
  { name: 'wf-report', path: '/report', component: Report },
]

describe('typical-content wrapping: fleet surfaces', () => {
  it.each(cases.map((page) => [page.name, page] as const))('writes %s', async (_name, page) => {
    await writePage(page, OUT)
  })
})
