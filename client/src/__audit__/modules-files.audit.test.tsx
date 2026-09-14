import { describe, it, vi } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Artifact, GitSource, Module, ModuleParameter, Profile } from '@/lib/api/types'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { AuthContext, type AuthState } from '@/lib/auth-session'
import { moduleKeys } from '@/features/modules/queries'
import { profileKeys } from '@/features/profiles/queries'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { View as ModuleList } from '@/features/modules/views/View'
import { View as ModuleDetail } from '@/features/modules/views/Detail'
import { View as FileList } from '@/features/files/views/View'

// Writes the modules list, the module detail page and the file store to .html
// for a WebKit render. Not an assertion test: the output is looked at. See
// harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The "no matches" row of a list page is behind client state - the search box -
// and the harness renders with no JavaScript, so typing into it is not
// available. The debounce hook is what both pages read their active filter
// from, so mocking it hands the page a filter it can render the state for.
// `search` itself stays '' (that is a `useState`), so the box renders empty
// beside the row, which is the one thing in these two PNGs that is a harness
// artifact rather than the page.
let filter = ''
vi.mock('@/hooks/use-debounced-value', () => ({
  useDebouncedValue: (value: unknown) => value,
  useDebouncedValueWithStatus: () => [filter, false],
}))

const STAMP = '2026-09-01T08:00:00Z'

// The artifact the three profiles and two modules below reference, at 89
// characters of path - the column with no bound on it.
const REFERENCED =
  'etc/traefik/dynamic/middlewares/ratelimit/production/eu-central-1/edge-node-overrides.yml'

const pulls = (artifact: string) =>
  `file "/etc/traefik/dynamic/overrides.yml" { source = "konfig://${artifact}" }`

const param = (name: string, value?: string): ModuleParameter =>
  value === undefined
    ? ({ name } as ModuleParameter)
    : ({ name, default: value } as ModuleParameter)

const module = (name: string, parameters: ModuleParameter[], over: Partial<Module> = {}): Module =>
  ({
    id: name,
    name,
    document: '',
    parameters,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }) as Module

// The eight shapes a module's parameter contract really produces, and every one
// of them is a width problem on a two-column card in a narrow aside:
//
//   - a 61-character screaming-snake name (the longest thing the repo declares);
//   - a default that is a 46-character path, and one that is a 96-character
//     command line, so the *value* column has to wrap too;
//   - a default that is an opaque 64-character token with no break opportunity;
//   - `default = ""` and `default = " "`, which render as a quoted literal;
//   - a required parameter, which renders as a badge instead;
//   - two short ones, so the same row layout can be read both ways.
const CONTRACT: ModuleParameter[] = [
  param(
    'OBSERVABILITY_NODE_EXPORTER_TEXTFILE_COLLECTOR_DIRECTORY',
    '/var/lib/node_exporter/textfile_collectors',
  ),
  param('TRAEFIK_DYNAMIC_CONFIG_PATH', LONG.path),
  param(
    'extra_collector_flags',
    '--collector.textfile.directory=/var/lib/node_exporter/textfile --collector.systemd --no-collector.wifi',
  ),
  param('release_digest', `sha256:${'4f8c1e9a'.repeat(8)}`),
  param('scrape_interval'),
  param('tls_client_certificate_authority_bundle'),
  param('extra_labels', ''),
  param('listen_address', '0.0.0.0:9100'),
  param('port', '9100'),
]

const EXPORTER = module('platform/observability/node-exporter', CONTRACT, {
  document_path: 'modules/platform/observability/node-exporter-textfile-collectors.hcl',
  document: [
    'file "/etc/systemd/system/node-exporter.service" {',
    '  source = "konfig://etc/systemd/system/node-exporter.service"',
    '  mode   = "0644"',
    '  owner  = "root"',
    '}',
    '',
    'service "node_exporter" { enable = true running = true }',
  ].join('\n'),
})

// Six modules, each carrying a shape the git source really produces: fully
// qualified paths of every length, a six-parameter contract whose joined names
// are the widest cell on the page, and a one-word module with no parameters at
// all.
const MODULES: Module[] = [
  EXPORTER,
  module('platform/edge/traefik-dynamic-configuration', [
    param('TRAEFIK_DYNAMIC_CONFIG_PATH', LONG.path),
    param('ratelimit_average'),
    param('ratelimit_burst', '200'),
    param('entrypoint_web_address', ':80'),
    param('entrypoint_websecure_address', ':443'),
    param('acme_email', LONG.email),
  ]),
  module(
    'base/security/hardening-cis-benchmark-level-2',
    [
      param('ssh_permit_root_login', 'no'),
      param('audit_rules_path', '/etc/audit/rules.d/konfig-cis.rules'),
      param('password_max_days', '90'),
    ],
    { document: pulls(REFERENCED) },
  ),
  module('platform/data/postgresql-primary-with-streaming-replication', [
    param('replication_slot_name'),
    param('wal_keep_size', '2GB'),
  ]),
  module('nginx', [], { document: pulls(REFERENCED) }),
  module('platform/observability/prometheus-node-exporter-textfile-collectors-eu-central-1', [
    param('collector_directory', '/var/lib/node_exporter/textfile_collectors'),
  ]),
]

const profile = (id: string, name: string, over: Partial<Profile> = {}): Profile =>
  ({
    id,
    name,
    selector: {},
    document: '',
    includes: [],
    priority: 10,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }) as Profile

// Three profiles include the exporter, so the "used by" list has rows and the
// header carries a reach count. Two of the names are as long as a profile name
// gets, because that list truncates.
const PROFILES: Profile[] = [
  profile('p1', 'observability-baseline-eu-central-1-production', {
    includes: [{ module: EXPORTER.name, args: { port: '9100' } }],
    document: pulls(REFERENCED),
  }),
  profile('p2', 'edge', {
    includes: [
      { module: EXPORTER.name, args: {} },
      { module: 'platform/edge/traefik-dynamic-configuration', args: {} },
    ],
    document: pulls(REFERENCED),
  }),
  profile('p3', 'database-primary-with-streaming-replication-eu-central-1', {
    includes: [{ module: EXPORTER.name, args: {} }],
    document: pulls(REFERENCED),
  }),
]

const GIT: GitSource = {
  id: 'g1',
  repo: 'git@github.com:kontrolplane/platform-configuration.git',
  branch: 'main',
  github_installation_id: 0,
  last_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  last_error: '',
  created_at: STAMP,
  updated_at: STAMP,
}

const artifact = (name: string, size: number, hash: string): Artifact =>
  ({ id: name, name, hash, size, created_at: STAMP, updated_at: STAMP }) as Artifact

const SHA = (seed: string) => (seed.repeat(64) + '0'.repeat(64)).slice(0, 64)

const STORE: Artifact[] = [
  artifact(REFERENCED, 4_812, SHA('a7f3c1e9')),
  artifact('etc/systemd/system/node-exporter.service', 512, SHA('4b81')),
  artifact(
    'usr/local/share/grafana/dashboards/fleet-overview-node-exporter.json',
    48_209_331,
    SHA('c3'),
  ),
  artifact('etc/MOTD', 0, SHA('e9d1')),
  artifact('opt/konfig/bin/collect-textfile-metrics.sh', 1_536, SHA('11')),
  artifact('etc/audit/rules.d/konfig-cis-benchmark-level-2.rules', 27_904, SHA('5f')),
  artifact('etc/nginx/conf.d/upstream-eu-central-1-production.conf', 2_048, SHA('82')),
  artifact('etc/pki/ca-trust/source/anchors/kontrolplane-internal-root-ca.crt', 4_096, SHA('d4')),
]

// The context directly, rather than AuthProvider over a fabricated cookie.
// features/files/files.test.tsx mints a JWT because it is testing the decode as
// well; here the account is only the gate on the delete column, and the cookie
// route costs a `document` at module scope - which TanStack's router reads as
// "there is a DOM" and then throws on `window`. The delete column matters
// because without it this table renders five columns where an owner sees six,
// which is the widest the row ever is.
const MANAGER: AuthState = {
  account: {
    id: 'u-1',
    organisation_id: 'o-1',
    email: LONG.email,
    role: 'owner',
    first_name: 'Ada',
    last_name: 'Lovelace-Hinterberger',
  },
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

const Files = () => (
  <AuthContext.Provider value={MANAGER}>
    <FileList />
  </AuthContext.Provider>
)

type Seed = NonNullable<PageCase['seed']>
type Client = Parameters<Seed>[0]

async function fail(client: Client, key: readonly unknown[]) {
  await client.prefetchQuery({
    queryKey: key,
    queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
  })
}

const MODULE_DESTINATIONS = [
  '/agents',
  '/documentation',
  '/modules',
  '/modules/$moduleId',
  '/profiles',
  '/profiles/$profileId',
  '/values',
]

const list: Omit<PageCase, 'name' | 'width'> = {
  path: '/modules',
  component: ModuleList,
  destinations: MODULE_DESTINATIONS,
  seed: (client) => {
    client.setQueryData(moduleKeys.all, MODULES)
    client.setQueryData(profileKeys.all, PROFILES)
  },
}

const listEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(moduleKeys.all, [])
    client.setQueryData(profileKeys.all, [])
  },
}

const listFailed: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: async (client) => {
    client.setQueryData(profileKeys.all, PROFILES)
    await fail(client, moduleKeys.all)
  },
}

// The detail page reads its own id out of the route, and the harness navigates
// to the `path` it is given verbatim - so `/modules/$moduleId` is requested as
// a URL with a literal `$` segment, which TanStack matches against nothing at
// all: `router.state.matches` came back `[]` and the page rendered 0 characters.
// (A module seeded with the id `$moduleId` would not have helped; the route
// never matched.)
//
// So the detail page gets a router of its own, at a real URL, mounted inside the
// harness's static route. The frame, the width and the stylesheet are still the
// harness's, which is all this audit needs from it; the inner router is what
// resolves `$moduleId` to `m-1` and every `to` the page links at.
const DETAIL_ID = 'm-1'

const detailRoot = createRootRoute()
const detailRouter = createRouter({
  routeTree: detailRoot.addChildren([
    createRoute({
      getParentRoute: () => detailRoot,
      path: '/modules/$moduleId',
      component: ModuleDetail,
    }),
    ...MODULE_DESTINATIONS.filter((p) => p !== '/modules/$moduleId').map((path) =>
      createRoute({ getParentRoute: () => detailRoot, path }),
    ),
  ]),
  history: createMemoryHistory({ initialEntries: [`/modules/${DETAIL_ID}`] }),
})
await detailRouter.load()

const DetailAtUrl = () => <RouterProvider router={detailRouter} />

const detailSeed = (client: Client) => {
  client.setQueryData(moduleKeys.all, [
    module(EXPORTER.name, CONTRACT, { ...EXPORTER, id: DETAIL_ID }),
  ])
  client.setQueryData(profileKeys.all, PROFILES)
  client.setQueryData(agentKeys.all, [])
  client.setQueryData(fileKeys.gitSource, GIT)
}

const detail: Omit<PageCase, 'name' | 'width'> = {
  path: '/modules',
  component: DetailAtUrl,
  seed: detailSeed,
}

const detailLoading: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    client.setQueryData(profileKeys.all, PROFILES)
    client.setQueryData(fileKeys.gitSource, GIT)
  },
}

const detailGone: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    client.setQueryData(moduleKeys.all, [])
    client.setQueryData(profileKeys.all, PROFILES)
    client.setQueryData(fileKeys.gitSource, GIT)
  },
}

const detailFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    client.setQueryData(profileKeys.all, PROFILES)
    await fail(client, moduleKeys.all)
  },
}

// The module is loaded, its profiles are not: the aside's error panel, which is
// the one reading on this page that must not look like "nothing includes it".
const detailProfilesFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    client.setQueryData(moduleKeys.all, [
      module(EXPORTER.name, CONTRACT, { ...EXPORTER, id: DETAIL_ID }),
    ])
    client.setQueryData(agentKeys.all, [])
    client.setQueryData(fileKeys.gitSource, GIT)
    await fail(client, profileKeys.all)
  },
}

// No git source: that is what puts the manager's delete column on the table, so
// it is the widest the row ever is.
const files: Omit<PageCase, 'name' | 'width'> = {
  path: '/files',
  component: Files,
  destinations: ['/source', '/profiles', '/agents', '/documentation'],
  seed: (client) => {
    client.setQueryData(fileKeys.all, STORE)
    client.setQueryData(fileKeys.gitSource, null)
    client.setQueryData(profileKeys.all, PROFILES)
    client.setQueryData(moduleKeys.all, MODULES)
  },
}

const filesGitManaged: Omit<PageCase, 'name' | 'width'> = {
  ...files,
  seed: (client) => {
    client.setQueryData(fileKeys.all, STORE)
    client.setQueryData(fileKeys.gitSource, GIT)
    client.setQueryData(profileKeys.all, PROFILES)
    client.setQueryData(moduleKeys.all, MODULES)
  },
}

const filesEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...files,
  seed: (client) => {
    client.setQueryData(fileKeys.all, [])
    client.setQueryData(fileKeys.gitSource, null)
    client.setQueryData(profileKeys.all, [])
    client.setQueryData(moduleKeys.all, [])
  },
}

const filesFailed: Omit<PageCase, 'name' | 'width'> = {
  ...files,
  seed: async (client) => {
    client.setQueryData(fileKeys.gitSource, null)
    client.setQueryData(profileKeys.all, PROFILES)
    client.setQueryData(moduleKeys.all, MODULES)
    await fail(client, fileKeys.all)
  },
}

// The store is known, the config that references it is not: every "used by"
// cell is the unknown reading rather than a count.
const filesUsesFailed: Omit<PageCase, 'name' | 'width'> = {
  ...files,
  seed: async (client) => {
    client.setQueryData(fileKeys.all, STORE)
    client.setQueryData(fileKeys.gitSource, null)
    await fail(client, profileKeys.all)
    await fail(client, moduleKeys.all)
  },
}

const CASES: [string, Omit<PageCase, 'name' | 'width'>, number | undefined, string][] = [
  ['modules-desktop', list, undefined, ''],
  ['modules-narrow', list, 560, ''],
  ['modules-nomatches', list, undefined, 'zzzzz'],
  ['modules-nomatches-narrow', list, 560, 'zzzzz'],
  ['modules-empty', listEmpty, undefined, ''],
  ['modules-empty-narrow', listEmpty, 560, ''],
  ['modules-failed', listFailed, undefined, ''],
  ['modules-failed-narrow', listFailed, 560, ''],

  ['detail-desktop', detail, undefined, ''],
  ['detail-narrow', detail, 560, ''],
  ['detail-profiles-failed', detailProfilesFailed, undefined, ''],
  ['detail-profiles-failed-narrow', detailProfilesFailed, 560, ''],
  ['detail-loading', detailLoading, undefined, ''],
  ['detail-loading-narrow', detailLoading, 560, ''],
  ['detail-gone', detailGone, undefined, ''],
  ['detail-gone-narrow', detailGone, 560, ''],
  ['detail-failed', detailFailed, undefined, ''],

  ['files-desktop', files, undefined, ''],
  ['files-narrow', files, 560, ''],
  ['files-git-managed', filesGitManaged, undefined, ''],
  ['files-uses-failed', filesUsesFailed, undefined, ''],
  ['files-uses-failed-narrow', filesUsesFailed, 560, ''],
  ['files-nomatches', files, undefined, 'zzzzz'],
  ['files-nomatches-narrow', files, 560, 'zzzzz'],
  ['files-empty', filesEmpty, undefined, ''],
  ['files-empty-narrow', filesEmpty, 560, ''],
  ['files-failed', filesFailed, undefined, ''],
  ['files-failed-narrow', filesFailed, 560, ''],
]

describe('modules and files layout', () => {
  it.each(CASES)('writes %s', async (name, page, width, search) => {
    filter = search
    await writePage({ ...page, name, width }, OUT)
    filter = ''
  })
})
