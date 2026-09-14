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
import type { DesiredState, ResourceOutcome, ResourceSource } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { StateReport } from '@/features/agents/components/StateReport'
import { View as StateTab } from '@/features/agents/views/$agentId/state/View'

// Writes the agent state tab, and the report component the same feature owns, to
// .html for a WebKit render. Not an assertion test: the output is looked at. See
// harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const AGENT_ID = 'a-1'

// The tab reads its id through `useParams({ from: '/app/agents/$agentId' })`, so
// the route it renders under has to carry that id *and* be matched by the URL.
// The harness's flat tree cannot do both - it uses `path` as the route path and
// as the history entry, and a history entry with a literal `$agentId` in it
// matches no param route (probed: zero matches, so the page renders as an empty
// string and reads as a page with no clipping at all). So the case mounts the
// same three-level tree the tab's own View.test.tsx builds, inside the harness's
// providers, and the harness's job narrows to the real stylesheet, the page inset
// and the width. Built in `seed`, which the harness awaits, because router.load()
// is async and a component cannot await.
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

// 109 characters, no spaces: a file resource under a deep prefix with the
// datacentre and hostname already rendered into it. The widest single token this
// page ever holds, and a *structured* one - it breaks at every `/` and `-`, so
// the wrapping rule for it is break-words and not break-all.
const TEMPLATED =
  '/etc/traefik/dynamic/conf.d/middlewares/eu-central-1/ratelimit-web-edge-07-ingress-override-defaults.yml'

const LONG_PROFILE = 'edge-ingress-hardening-eu-central-1-production'

const profile = (name: string): ResourceSource => ({ origin: 'profile', profile_name: name })

const module = (name: string): ResourceSource => ({
  origin: 'module',
  module_name: name,
  profile_name: LONG_PROFILE,
})

// Three lines of stderr, no short words: an apt failure as internal/agent/exec.go
// relays it, which is what a `failed (...)` reason really holds.
const STDERR = [
  'dpkg: error processing archive /var/cache/apt/archives/traefik_3.1.4-1_amd64.deb (--unpack):',
  ' trying to overwrite /usr/local/share/traefik/configuration/defaults.yaml, which is also in package traefik-configuration 2.11.9-2',
  'E: Sub-process /usr/bin/dpkg returned an error code (1); unattended-upgrades held the dpkg frontend lock for 240 seconds',
].join('\n')

// A deliberately adversarial-but-real desired state: nine kinds, every kind's
// widest field populated the way an operator's repo populates it.
const state = {
  files: [
    {
      name: TEMPLATED,
      path: TEMPLATED,
      content:
        '# rendered from templates/middlewares-ratelimit.yml.tmpl\nhttp:\n  middlewares:\n    ratelimit: { average: 400, burst: 200, period: "1m" }\n',
      mode: '0640',
      owner: 'traefik',
      group: 'traefik',
      ensure: 'file',
      only_if: 'test -d /etc/traefik/dynamic',
      require: ['package.traefik', 'file./etc/traefik/dynamic'],
    },
    {
      name: 'sshd_config',
      path: '/etc/ssh/sshd_config',
      content: 'PermitRootLogin no\nPasswordAuthentication no\n',
      validate: 'sshd -t -f %s',
      mode: '0600',
    },
  ],
  packages: [
    { name: 'traefik', ensure: 'present', version: '3.1.4-1~bpo12+1' },
    { name: 'unattended-upgrades', ensure: 'present' },
  ],
  services: [{ name: 'traefik.service', ensure: 'running', enabled: true }],
  commands: [
    {
      name: 'reload-traefik-after-dynamic-configuration-change',
      run: LONG.command,
      unless: 'systemctl is-active --quiet traefik',
      watch: [`file.${TEMPLATED}`],
    },
  ],
  users: [
    {
      name: 'platform-engineering-oncall',
      ensure: 'present',
      uid: '4019',
      shell: '/usr/sbin/nologin',
    },
  ],
  groups: [{ name: 'traefik', ensure: 'present', gid: '4019' }],
  crons: [],
  gits: [
    {
      name: 'deploy-checkout',
      repository: 'https://git.kontrolplane.example/platform/observability-node-exporter.git',
      path: '/srv/platform/observability/node-exporter',
      revision: 'release/2026.09',
      force_reset: true,
    },
  ],
  archives: [],
  sysctls: [{ name: 'net.ipv4.conf.all.accept_redirects', value: '0', persist: true }],
  mounts: [],
  kernel_modules: [],
  lines: [
    {
      name: 'permit-root-login',
      path: '/etc/ssh/sshd_config',
      line: 'PermitRootLogin no',
      regexp: '^#?\\s*PermitRootLogin\\s+',
      ensure: 'present',
    },
  ],
  blocks: [],
  pkgrepos: [
    {
      name: 'kontrolplane-internal',
      ensure: 'present',
      uri: 'https://packages.kontrolplane.example/debian/internal-platform-apt-mirror',
      suites: ['bookworm'],
      components: ['main', 'contrib'],
      key_url: 'https://packages.kontrolplane.example/keys/internal-platform-signing-key.asc',
      gpg_check: false,
    },
  ],
  systemd_units: [],
  beacons: [
    {
      name: 'dynamic-configuration-directory',
      type: 'file',
      path: '/etc/traefik/dynamic',
      interval: 30,
    },
  ],
  sources: {
    [`file.${TEMPLATED}`]: profile(LONG_PROFILE),
    'file.sshd_config': module('base-hardening-sshd-and-pam'),
    'package.traefik': profile(LONG_PROFILE),
    'package.unattended-upgrades': { origin: 'manual' },
    'service.traefik.service': profile('baseline'),
    'cmd.reload-traefik-after-dynamic-configuration-change': profile(LONG_PROFILE),
    // An origin this console has no icon for: SourcePill shows the word.
    'user.platform-engineering-oncall': { origin: 'federated-inventory-import' },
    'group.traefik': profile('baseline'),
    'git.deploy-checkout': profile(LONG_PROFILE),
    'sysctl.net.ipv4.conf.all.accept_redirects': profile('baseline'),
    'line_in_file.permit-root-login': module('base-hardening-sshd-and-pam'),
    'pkgrepo.kontrolplane-internal': profile(LONG_PROFILE),
    'beacon.dynamic-configuration-directory': profile('baseline'),
  } as Record<string, ResourceSource>,
  outcomes: {
    [`file.${TEMPLATED}`]: 'applied',
    'file.sshd_config': 'unchanged',
    'package.traefik': 'failed',
    'package.unattended-upgrades': 'unchanged',
    'service.traefik.service': 'skipped',
    // The agent's own word for a verdict this bundle has never heard of: an
    // unbounded string in a badge that is nowrap + overflow-hidden.
    'cmd.reload-traefik-after-dynamic-configuration-change':
      'partially_applied_pending_reboot_window',
    'user.platform-engineering-oncall': 'unchanged',
    'git.deploy-checkout': 'applied',
  } as Record<string, ResourceOutcome>,
  converged_at: '2026-09-14T08:14:22Z',
  converged_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  source_sha: '3b71de9042ac5188fe6cba7710d4392bb5e0a1c7',
  orphans: [
    { id: `file.${TEMPLATED}.disabled`, kind: 'file', orphaned_at: '2026-09-01T11:02:00Z' },
    { id: 'cmd.rotate-ingress-certificates-before-the-quarterly-audit', kind: 'cmd' },
  ],
  // A resource kind this console has no section for, which is the point of it.
  zfs_datasets: [{ name: 'tank/platform/observability' }, { name: 'tank/platform/artefacts' }],
} as unknown as DesiredState

// qlmanage caps the render at 1300px, so the nine-kind document above only ever
// shows its first four sections. The same document with those four emptied puts
// the remaining kinds, and the orphans card under them, on screen.
const TAIL = {
  ...state,
  files: [],
  packages: [],
  services: [],
  commands: [],
} as unknown as DesiredState

// And the last two panels under everything else: the beacons section and the
// orphans card.
const ORPHANS = {
  ...TAIL,
  users: [],
  groups: [],
  gits: [],
  sysctls: [],
  lines: [],
  pkgrepos: [],
} as unknown as DesiredState

// The one row where both `auto` tracks of the resource grid are at their cap at
// once: the command's source is the 45-character profile and its verdict is the
// word the console cannot read, so the provenance and outcome columns are both
// asking for 14rem and the `minmax(0,1fr)` name column gets whatever is left.
// Every other section puts a short pill in at least one of the two, so this row
// is the only test of that, and it sits below qlmanage's 1300px crop in the
// document above.
const CROWDED = {
  ...state,
  files: [],
  packages: [],
  services: [],
  users: [],
  groups: [],
  gits: [],
  sysctls: [],
  lines: [],
  pkgrepos: [],
  beacons: [],
  orphans: [],
} as unknown as DesiredState

// The "declares no resources" reading: a successful request whose answer is
// genuinely empty.
const EMPTY = {
  files: [],
  packages: [],
  services: [],
  commands: [],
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
} as unknown as DesiredState

// The report component, rendered on its own: it is this feature's, it renders
// inside a task row and a dialog rather than on a route, and the verdict badge
// and the multi-line failure reason are the two widest things it holds.
const REPORT = [
  'summary: 2 changed, 1 failed, 1 skipped, 9 unchanged',
  `file.${TEMPLATED}: would change`,
  '@@ -3,4 +3,4 @@',
  ' http:',
  '   middlewares:',
  '-    ratelimit: { average: 100, burst: 50 }',
  '+    ratelimit: { average: 400, burst: 200, period: "1m", sourceCriterion: { requestHeaderName: "x-forwarded-for" } }',
  '   routers: {}',
  `package.traefik: failed (apt-get install -y traefik=3.1.4-1~bpo12+1: exit status 100: ${STDERR})`,
  'service.traefik.service: skipped (require package.traefik failed)',
  'cmd.reload-traefik-after-dynamic-configuration-change: partially_applied_pending_reboot_window (the host defers a restart to its maintenance window)',
  'file.sshd_config: unchanged (only_if)',
  'beacons: 1 armed',
].join('\n')

function Report() {
  return <StateReport text={REPORT} headline="1 of 13 resource(s) failed" tone="failed" />
}

// One case: the harness mounts `Mounted`, which is the tab's own router built in
// `seed` after the cache is seeded.
function tab(name: string, seedCache: (client: QueryClient) => void | Promise<void>) {
  let router: AnyRouter | undefined
  return {
    name,
    path: '/state',
    destinations: ['/agents', '/documentation'],
    seed: async (client: QueryClient) => {
      await seedCache(client)
      router = await stateRouter()
    },
    component: () => (router ? <RouterProvider router={router} /> : null),
  } satisfies Omit<PageCase, 'width'>
}

const cases: Omit<PageCase, 'width'>[] = [
  tab('state', (client) => client.setQueryData(agentKeys.state(AGENT_ID), state)),
  tab('state-tail', (client) => client.setQueryData(agentKeys.state(AGENT_ID), TAIL)),
  tab('state-orphans', (client) => client.setQueryData(agentKeys.state(AGENT_ID), ORPHANS)),
  tab('state-crowded', (client) => client.setQueryData(agentKeys.state(AGENT_ID), CROWDED)),
  tab('state-empty', (client) => client.setQueryData(agentKeys.state(AGENT_ID), EMPTY)),
  tab('state-failed', (client) =>
    client.prefetchQuery({
      queryKey: agentKeys.state(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the request to the controlplane failed')),
    }),
  ),
  { name: 'state-report', path: '/report', component: Report },
]

describe('agent state tab layout', () => {
  it.each(
    cases.flatMap((page) => [
      [`${page.name}-desktop`, page, undefined] as const,
      [`${page.name}-narrow`, page, 560] as const,
    ]),
  )('writes %s', async (name, page, width) => {
    await writePage({ ...page, name, width }, OUT)
  })
})
