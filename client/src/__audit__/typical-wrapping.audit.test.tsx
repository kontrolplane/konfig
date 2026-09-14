import type { ReactElement } from 'react'
import { describe, it } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { writePage, type PageCase } from './harness'
import type {
  Agent,
  Artifact,
  GitSource,
  Module,
  ModuleParameter,
  Profile,
  Value,
} from '@/lib/api/types'
import { AuthContext, type AuthState } from '@/lib/auth-session'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { moduleKeys } from '@/features/modules/queries'
import { profileKeys } from '@/features/profiles/queries'
import { valueKeys } from '@/features/values/queries'
import { View as ProfileList } from '@/features/profiles/views/View'
import { View as ProfileDetail } from '@/features/profiles/views/Detail'
import { View as ValueList } from '@/features/values/views/View'
import { View as ValueDetail } from '@/features/values/views/Detail'
import { View as ModuleList } from '@/features/modules/views/View'
import { View as ModuleDetail } from '@/features/modules/views/Detail'
import { View as FileList } from '@/features/files/views/View'

// The second pass of the layout audit, and the opposite question from the
// first: not "is anything cut off" but "does anything wrap that shouldn't".
//
// The other audit files in this directory are adversarial on purpose - a
// 61-character parameter name, a 400-character base64 blob, a selector naming
// three facts - and they proved that nothing clips. They cannot answer this
// question, because every cell in them is meant to wrap. So this file seeds the
// fleet an operator actually has (`web-tier`, `base`, `observability`,
// `profiles/web.hcl`, `role=web`, `environment=production`) with one long row
// per page for contrast, and asks whether the typical rows are one line each.
//
// Judged at the natural width only. 560px is desktop layout squeezed thin with
// `sm:`/`lg:` still on (harness.tsx), so wrapping there says nothing about
// wrapping quality - and `width: 1024` turned out to say nothing either: the
// harness viewport *is* 1024, so every one of these pages rendered byte-identical
// PNGs at `width: 1024` and at `width: undefined` (probed, md5-equal). The
// second data point would have to come from a real browser.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const STAMP = '2026-09-13T17:42:09Z'
const BORN = '2026-08-01T09:00:00Z'

// ---------------------------------------------------------------- fleet

const agent = (id: string, name: string, facts: Record<string, string>): Agent =>
  ({
    id,
    name,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts,
  }) as Agent

// Four hosts, three of them the length a hostname really is and one fully
// qualified, so an "applies to" list has a long entry beside short ones.
const FLEET: Agent[] = [
  agent('a1', 'web-01', { role: 'web', environment: 'production' }),
  agent('a2', 'db-02.eu-west-1', { role: 'database', environment: 'production' }),
  agent('a3', 'cache-03', { role: 'cache', environment: 'production' }),
  agent('a4', 'web-edge-07.eu-central-1.prod.internal', {
    role: 'web',
    environment: 'production',
  }),
]

const fact = (f: string, value: string) => ({ fact: f, operator: 'equals' as const, value })

const WEB = { requirements: [fact('role', 'web')] }
const PROD = { requirements: [fact('environment', 'production')] }
const ALL = { requirements: [] }

// The one long row per page: a three-fact selector, which is the shape the
// first pass was built around. Here it is the contrast, not the subject.
const EDGE = {
  requirements: [
    fact('role', 'edge'),
    fact('environment', 'production'),
    fact('datacentre', 'eu-central-1'),
  ],
}

const GIT: GitSource = {
  id: 'g1',
  repo: 'git@github.com:example/konfig-config.git',
  branch: 'main',
  github_installation_id: 0,
  last_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  last_error: '',
  created_at: BORN,
  updated_at: STAMP,
}

// ---------------------------------------------------------------- modules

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
    created_at: BORN,
    updated_at: STAMP,
    ...over,
  }) as Module

// `port = 9100` is the row the brief names: a typical parameter and a typical
// default have to stay on one line, side by side.
const NGINX = module(
  'modules/nginx',
  [
    param('port', '9100'),
    param('worker_processes', 'auto'),
    param('config_path', '/etc/nginx/nginx.conf'),
    param('server_name'),
  ],
  {
    id: 'm-nginx',
    document_path: 'modules/nginx/main.hcl',
    document: 'service "nginx" { enable = true }\n',
  },
)

const MODULES: Module[] = [
  NGINX,
  module('node-exporter', [param('port', '9100'), param('scrape_interval', '15s')], {
    document_path: 'modules/node-exporter/main.hcl',
  }),
  module('base', [], { document_path: 'modules/base/main.hcl' }),
  module('promtail', [param('loki_url'), param('log_level', 'info')], {
    document_path: 'modules/promtail/main.hcl',
  }),
  // The long row, for contrast only.
  module(
    'platform/observability/prometheus-node-exporter-textfile-collectors',
    [param('collector_directory', '/var/lib/node_exporter/textfile_collectors')],
    { document_path: 'modules/platform/observability/node-exporter-textfile.hcl' },
  ),
]

// ---------------------------------------------------------------- profiles

const include = (mod: string, args: Record<string, string> = {}) => ({ module: mod, args })

const profile = (over: Partial<Profile>): Profile =>
  ({
    id: crypto.randomUUID(),
    name: 'web-tier',
    selector: WEB,
    document: '',
    document_path: 'profiles/web.hcl',
    includes: [],
    priority: 10,
    created_at: BORN,
    updated_at: STAMP,
    ...over,
  }) as Profile

const WEB_TIER = profile({
  id: 'p1',
  name: 'web-tier',
  selector: WEB,
  priority: 10,
  document_path: 'profiles/web.hcl',
  document: [
    'file "/etc/nginx/nginx.conf" {',
    '  source = "konfig://etc/nginx/nginx.conf"',
    '}',
  ].join('\n'),
  includes: [include('modules/nginx', { port: '9100' }), include('node-exporter')],
})

const PROFILES: Profile[] = [
  WEB_TIER,
  profile({ id: 'p2', name: 'base', selector: ALL, priority: 1, includes: [include('base')] }),
  profile({
    id: 'p3',
    name: 'observability',
    selector: PROD,
    priority: 20,
    document_path: 'profiles/observability.hcl',
    includes: [include('node-exporter', { port: '9100' }), include('promtail')],
  }),
  profile({
    id: 'p4',
    name: 'nightly-patch',
    selector: WEB,
    priority: 5,
    document_path: 'profiles/nightly-patch.hcl',
  }),
  // The long row.
  profile({
    id: 'p5',
    name: 'decommissioned-legacy-mail-relay-profile',
    selector: EDGE,
    priority: 30,
    document_path: 'environments/production/eu-central-1/profiles/mail-relay.hcl',
    includes: [include('platform/observability/prometheus-node-exporter-textfile-collectors')],
  }),
]

// ---------------------------------------------------------------- values

const value = (over: Partial<Value>): Value =>
  ({
    id: crypto.randomUUID(),
    name: 'web-tier',
    selector: WEB,
    data: {},
    priority: 10,
    created_at: BORN,
    updated_at: STAMP,
    ...over,
  }) as Value

const VALUE_ID = 'v-web-tier'

const WEB_VALUES = value({
  id: VALUE_ID,
  name: 'web-tier',
  selector: WEB,
  priority: 10,
  data: {
    // A typical key and a typical value: nine characters against four.
    NGINX_PORT: '9100',
    LOG_LEVEL: 'info',
    TLS_CERT_PATH: '/etc/ssl/certs/web.pem',
    // One long key and one sealed marker, for contrast against the rows above.
    OBSERVABILITY_NODE_EXPORTER_TEXTFILE_DIRECTORY: '/var/lib/node_exporter/textfile_collector',
    SESSION_SIGNING_KEY: 'ENC[AES256_GCM,data:c2VhbGVk,iv:9f2c4a7e,tag:1b83d560,type:str]',
  },
})

const VALUES: Value[] = [
  WEB_VALUES,
  value({
    id: 'v2',
    name: 'base',
    selector: ALL,
    priority: 1,
    data: { MOTD: 'managed by konfig' },
  }),
  value({
    id: 'v3',
    name: 'observability',
    selector: PROD,
    priority: 20,
    data: { SCRAPE_INTERVAL: '15s', LOKI_URL: 'https://loki.internal' },
  }),
  value({
    id: 'v4',
    name: 'db-tuning',
    selector: { requirements: [fact('role', 'database')] },
    priority: 30,
    data: { SHARED_BUFFERS: '8GB', WORK_MEM: '64MB' },
  }),
  // The long row.
  value({
    id: 'v5',
    name: 'traefik-dynamic-configuration-eu-central-1-emergency-override',
    selector: EDGE,
    priority: 90,
    data: { OBSERVABILITY_NODE_EXPORTER_TEXTFILE_DIRECTORY: '/var/lib/node_exporter' },
  }),
]

// ---------------------------------------------------------------- artifacts

const artifact = (name: string, size: number, hash: string): Artifact =>
  ({ id: name, name, hash, size, created_at: BORN, updated_at: STAMP }) as Artifact

const SHA = (seed: string) => (seed.repeat(64) + '0'.repeat(64)).slice(0, 64)

// `traefik.yml` is the row the brief names: the name column is `w-full
// min-w-48`, so the question is whether a short path stays on one line while
// the size, hash and used-by columns keep their own width.
const STORE: Artifact[] = [
  artifact('traefik.yml', 4_812, SHA('a7f3c1e9')),
  artifact('etc/motd', 64, SHA('4b81')),
  artifact('etc/nginx/nginx.conf', 2_048, SHA('c3')),
  artifact('opt/konfig/bin/collect.sh', 1_536, SHA('11')),
  // The long row.
  artifact(
    'etc/traefik/dynamic/middlewares/ratelimit/production/eu-central-1/edge-overrides.yml',
    27_904,
    SHA('5f'),
  ),
]

// A profile and a module that pull two of them, so "used by" has real counts
// beside the zero readings rather than only dashes.
const PULLERS: Profile[] = [
  profile({
    id: 'pull',
    name: 'web-tier',
    document: 'file "/etc/nginx/nginx.conf" { source = "konfig://etc/nginx/nginx.conf" }',
  }),
]

// The account is only the gate on the delete column, which is the widest the
// files row ever is. AuthContext directly rather than AuthProvider over a
// fabricated cookie: see modules-files.audit.test.tsx for why the cookie route
// costs a module-scope `document` the router then misreads.
const OWNER: AuthState = {
  account: {
    id: 'u-1',
    organisation_id: 'o-1',
    email: 'ada@example.com',
    role: 'owner',
    first_name: 'Ada',
    last_name: 'Lovelace',
  },
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

const withOwner = (Page: () => ReactElement | null) => () => (
  <AuthContext.Provider value={OWNER}>
    <Page />
  </AuthContext.Provider>
)

// ---------------------------------------------------------------- detail routes
//
// A detail page reads its id out of the route, and the harness navigates to the
// `path` it is handed verbatim - so `/profiles/$profileId` is requested as a URL
// with a literal `$` segment, which matches nothing and renders the empty
// string. Each detail page therefore gets a router of its own at a real URL,
// mounted inside the harness's static route; the frame, the width and the
// stylesheet are still the harness's. Same device as
// modules-files.audit.test.tsx.
async function atUrl(
  path: string,
  url: string,
  component: () => ReactElement | null,
  destinations: readonly string[],
) {
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path, component }),
      ...destinations
        .filter((p) => p !== path)
        .map((p) => createRoute({ getParentRoute: () => root, path: p })),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
  })
  await router.load()
  return () => <RouterProvider router={router} />
}

const PROFILE_DESTINATIONS = [
  '/profiles',
  '/profiles/$profileId',
  '/agents',
  '/agents/$agentId',
  '/modules',
  '/modules/$moduleId',
  '/values',
  '/source',
  '/documentation',
]

const VALUE_DESTINATIONS = [
  '/values',
  '/values/$valueId',
  '/agents',
  '/agents/$agentId',
  '/profiles',
  '/modules',
  '/documentation',
]

const MODULE_DESTINATIONS = [
  '/modules',
  '/modules/$moduleId',
  '/agents',
  '/profiles',
  '/profiles/$profileId',
  '/values',
  '/documentation',
]

const ProfileDetailAtUrl = await atUrl(
  '/profiles/$profileId',
  '/profiles/p1',
  withOwner(ProfileDetail),
  PROFILE_DESTINATIONS,
)
const ValueDetailAtUrl = await atUrl(
  '/values/$valueId',
  `/values/${VALUE_ID}`,
  ValueDetail,
  VALUE_DESTINATIONS,
)
const ModuleDetailAtUrl = await atUrl(
  '/modules/$moduleId',
  '/modules/m-nginx',
  ModuleDetail,
  MODULE_DESTINATIONS,
)

// ---------------------------------------------------------------- cases

type Client = Parameters<NonNullable<PageCase['seed']>>[0]

const config = (client: Client) => {
  client.setQueryData(profileKeys.all, PROFILES)
  client.setQueryData(moduleKeys.all, MODULES)
  client.setQueryData(valueKeys.all, VALUES)
  client.setQueryData(agentKeys.all, FLEET)
  client.setQueryData(fileKeys.gitSource, GIT)
}

const profilesList: Omit<PageCase, 'name' | 'width'> = {
  path: '/profiles',
  component: ProfileList,
  destinations: PROFILE_DESTINATIONS,
  seed: config,
}

const profileDetail: Omit<PageCase, 'name' | 'width'> = {
  path: '/profiles',
  component: ProfileDetailAtUrl,
  seed: config,
}

const valuesList: Omit<PageCase, 'name' | 'width'> = {
  path: '/values',
  component: ValueList,
  destinations: VALUE_DESTINATIONS,
  seed: config,
}

const valueDetail: Omit<PageCase, 'name' | 'width'> = {
  path: '/values',
  component: ValueDetailAtUrl,
  seed: config,
}

const modulesList: Omit<PageCase, 'name' | 'width'> = {
  path: '/modules',
  component: ModuleList,
  destinations: MODULE_DESTINATIONS,
  seed: config,
}

const moduleDetail: Omit<PageCase, 'name' | 'width'> = {
  path: '/modules',
  component: ModuleDetailAtUrl,
  seed: config,
}

const files: Omit<PageCase, 'name' | 'width'> = {
  path: '/files',
  component: withOwner(FileList),
  destinations: ['/source', '/profiles', '/agents', '/documentation'],
  seed: (client) => {
    client.setQueryData(fileKeys.all, STORE)
    // null, so the delete column renders: the widest the row ever is.
    client.setQueryData(fileKeys.gitSource, null)
    client.setQueryData(profileKeys.all, PULLERS)
    client.setQueryData(moduleKeys.all, MODULES)
  },
}

// Every profile with no includes at all, which is the one shape that puts the
// modules column's `min-w-44` floor in charge of its width: with a dash in every
// row the column's own content asks for nothing, so whatever the floor claims is
// taken off the selector beside it. That is §8 defect 6, and it needs a fixture
// where no row has a long module name holding the column open.
const profilesNoModules: Omit<PageCase, 'name' | 'width'> = {
  ...profilesList,
  seed: (client) => {
    config(client)
    client.setQueryData(
      profileKeys.all,
      PROFILES.map((p) => ({ ...p, includes: [] })),
    )
  },
}

// The same two lists with the long contrast row removed, which is the stricter
// test and the one the RowFill mechanism demands. A long row holds a wrapping
// column open by its own max-content; with only typical rows in the table,
// whatever the column gets is whatever its floor claims - so this is where a
// floor that is too low shows up as a typical value wrapping.
const profilesTypicalOnly: Omit<PageCase, 'name' | 'width'> = {
  ...profilesList,
  seed: (client) => {
    config(client)
    client.setQueryData(profileKeys.all, PROFILES.slice(0, 4))
  },
}

const valuesTypicalOnly: Omit<PageCase, 'name' | 'width'> = {
  ...valuesList,
  seed: (client) => {
    config(client)
    client.setQueryData(valueKeys.all, VALUES.slice(0, 4))
  },
}

const CASES: [string, Omit<PageCase, 'name' | 'width'>, number | undefined][] = [
  ['typ-profiles-no-modules', profilesNoModules, undefined],
  ['typ-profiles-typical-only', profilesTypicalOnly, undefined],
  ['typ-values-typical-only', valuesTypicalOnly, undefined],
  ['typ-profiles', profilesList, undefined],
  ['typ-profile-detail', profileDetail, undefined],
  ['typ-files', files, undefined],
  ['typ-values', valuesList, undefined],
  ['typ-value-detail', valueDetail, undefined],
  ['typ-modules', modulesList, undefined],
  ['typ-module-detail', moduleDetail, undefined],
]

describe('typical-content wrapping', () => {
  it.each(CASES)('writes %s', async (name, page, width) => {
    await writePage({ ...page, name, width }, OUT)
  })
})
