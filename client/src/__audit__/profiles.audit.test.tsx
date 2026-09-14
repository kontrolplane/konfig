import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, Module, Profile } from '@/lib/api/types'
import { profileKeys } from '@/features/profiles/queries'
import { moduleKeys } from '@/features/modules/queries'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { View as ProfileList } from '@/features/profiles/views/View'
import { View as ProfileDetailView } from '@/features/profiles/views/Detail'
import { AuthProvider } from '@/lib/auth'
import { ListBody, ListCard } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Layers } from 'lucide-react'

// Writes the profiles list and one profile's detail page to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const fact = (f: string, value: string) => ({ fact: f, operator: 'equals' as const, value })

// The selector shape this page exists to render: three facts joined into one
// 60-character line with no space in it.
const EDGE = {
  requirements: [
    fact('role', 'edge'),
    fact('environment', 'production'),
    fact('datacentre', 'eu-central-1'),
  ],
}

const agent = (id: string, name: string, facts: Record<string, string>): Agent =>
  ({
    id,
    name,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts,
  }) as Agent

const fleet: Agent[] = [
  agent('a1', LONG.hostname, {
    role: 'edge',
    environment: 'production',
    datacentre: 'eu-central-1',
  }),
  agent('a2', 'web-edge-08.eu-central-1.prod.internal', {
    role: 'edge',
    environment: 'production',
    datacentre: 'eu-central-1',
  }),
  agent('a3', 'db-primary-02.eu-central-1.prod.internal', {
    role: 'database',
    environment: 'production',
    datacentre: 'eu-central-1',
  }),
  agent('a4', 'build-01', { role: 'build', environment: 'staging' }),
]

const profile = (over: Partial<Profile>): Profile =>
  ({
    id: crypto.randomUUID(),
    name: 'web',
    selector: EDGE,
    document: 'file "/etc/motd" {\n  content = "hello"\n}\n',
    document_path: 'profiles/web.hcl',
    includes: [],
    priority: 10,
    created_at: '2026-08-01T09:00:00Z',
    updated_at: '2026-09-13T17:42:09Z',
    ...over,
  }) as Profile

// A 60-character parameter name, and a templated path for its value: the two
// halves of the grid-cols-kv row on the detail page.
const LONG_ARG = 'observability_node_exporter_textfile_collector_directory_path'

const include = (module: string, args: Record<string, string>) => ({ module, args })

// Six profiles, each carrying one of the shapes a config repo really produces.
const profiles: Profile[] = [
  profile({
    id: 'p1',
    name: 'Web-Tier-Prod',
    selector: EDGE,
    priority: 10,
    includes: [
      include(LONG.module, { [LONG_ARG]: '/var/lib/node_exporter/textfile_collector' }),
      include('platform/ingress/traefik-dynamic-middlewares', { ratelimit_average: '200' }),
      include('platform/security/baseline-hardening', {}),
    ],
  }),
  profile({
    id: 'p2',
    name: 'platform/observability/base',
    selector: { requirements: [fact('environment', 'production')] },
    priority: 5,
    includes: [include(LONG.module, {})],
  }),
  // An empty selector: "all agents", and the whole fleet counted beside it.
  profile({
    id: 'p3',
    name: 'organisation-wide-baseline',
    selector: { requirements: [] },
    priority: 1,
  }),
  // Matches nothing: the zero-agent reading.
  profile({
    id: 'p4',
    name: 'decommissioned-legacy-mail-relay-profile',
    selector: { requirements: [fact('role', 'mailrelay'), fact('datacentre', 'us-east-2')] },
    priority: 20,
    includes: [include('platform/mail/postfix-relay', { relayhost: 'smtp.example.internal' })],
  }),
  // An include naming a module that does not exist, so the issue badge renders.
  profile({
    id: 'p5',
    name: 'edge-cache-varnish',
    selector: { requirements: [fact('role', 'edge')] },
    priority: 15,
    includes: [
      include('platform/cache/varnish-does-not-exist', { backend: 'web-edge-07' }),
      include('platform/observability/node-exporter-missing', {}),
    ],
  }),
  profile({
    id: 'p6',
    name: 'db',
    selector: { requirements: [fact('role', 'database')] },
    priority: 8,
  }),
]

const modules: Module[] = [
  {
    id: 'm1',
    name: LONG.module,
    document: '',
    parameters: [{ name: LONG_ARG, default: '/var/lib/node_exporter' }],
    created_at: '2026-08-01T09:00:00Z',
    updated_at: '2026-08-01T09:00:00Z',
  },
  {
    id: 'm2',
    name: 'platform/ingress/traefik-dynamic-middlewares',
    document: '',
    parameters: [{ name: 'ratelimit_average', default: '100' }],
    created_at: '2026-08-01T09:00:00Z',
    updated_at: '2026-08-01T09:00:00Z',
  },
  {
    id: 'm3',
    name: 'platform/security/baseline-hardening',
    document: '',
    parameters: [],
    created_at: '2026-08-01T09:00:00Z',
    updated_at: '2026-08-01T09:00:00Z',
  },
  {
    id: 'm4',
    name: 'platform/mail/postfix-relay',
    document: '',
    parameters: [{ name: 'relayhost' }],
    created_at: '2026-08-01T09:00:00Z',
    updated_at: '2026-08-01T09:00:00Z',
  },
]

const shared = (client: Parameters<NonNullable<PageCase['seed']>>[0]) => {
  client.setQueryData(fileKeys.gitSource, {
    repo: 'https://github.com/example/konfig-config',
    branch: 'main',
    last_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  })
}

const LIST_DESTINATIONS = [
  '/profiles/$profileId',
  '/agents',
  '/modules',
  '/values',
  '/documentation',
]

const list: Omit<PageCase, 'name' | 'width'> = {
  path: '/profiles',
  component: ProfileList,
  destinations: LIST_DESTINATIONS,
  seed: (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, profiles)
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

const listEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, [])
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

// The no-matches row needs a filter to be active, and the search text is
// `useState` inside View - unreachable from a static render, since no JS runs.
// So the row is rendered through the same ListBody the page uses, with the same
// colSpan and the same subject, on the same ListCard: what is being looked at is
// whether that sentence wraps inside the card at 560px, and this is the element
// that decides it.
function NoMatches() {
  return (
    <ListCard>
      <Table>
        <TableHeader>
          <TableRow className="border-b border-border hover:bg-transparent">
            <TableHead>name</TableHead>
            <TableHead>modules</TableHead>
            <TableHead>selector</TableHead>
            <TableHead className="text-right">agents</TableHead>
            <TableHead className="text-right">priority</TableHead>
            <TableHead>updated</TableHead>
            <TableHead aria-hidden className="w-10" />
          </TableRow>
        </TableHeader>
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered
          colSpan={7}
          subject="profiles"
          empty={{ icon: Layers, title: 'no profiles yet', hint: 'unreachable in this case.' }}
        >
          {null}
        </ListBody>
      </Table>
    </ListCard>
  )
}

const listNoMatches: Omit<PageCase, 'name' | 'width'> = {
  path: '/profiles',
  component: NoMatches,
}

const listFailed: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: async (client) => {
    shared(client)
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// The detail page's subject: eight includes with long args, a six-deep layer
// stack (every profile above shares an agent with it), and a long document_path.
// The detail page needs AuthProvider, which the harness does not provide:
// ConvergeNowButton in the page header reads the signed-in account, and without
// the provider that read throws into the router's error boundary, which renders
// an empty string. The first run of this file produced nine "rendered 0 chars"
// failures and no page at all. profile-detail-states.test.tsx wraps it for the
// same reason.
function ProfileDetail() {
  return (
    <AuthProvider>
      <ProfileDetailView />
    </AuthProvider>
  )
}

// How the detail page gets a subject at all, which took two attempts.
//
// The harness hands one string to both the route pattern and the history entry,
// so a route with a `$profileId` segment cannot be reached: mounted at
// `/profiles/$profileId` and navigated to at `/profiles/$profileId` it does not
// match, because TanStack types the location's segment as a param too. So the
// route is literal, `useParams({ strict: false })` hands the page `{}`, and
// `profileId` is undefined - which means `find((p) => p.id === profileId)` is
// looking for a profile whose id is undefined. Giving the subject exactly that
// is what puts the real page on screen. Nothing renders an id, and every link
// the page builds comes from some *other* profile's id, so none of this is
// visible in the output being looked at.
const SUBJECT_ID = undefined as unknown as string

const subject = profile({
  id: SUBJECT_ID,
  name: 'Web-Tier-Prod',
  selector: EDGE,
  priority: 10,
  document_path: 'environments/production/eu-central-1/profiles/web-tier-prod.hcl',
  document: [
    'file "/etc/traefik/dynamic/middlewares-ratelimit.yml" {',
    '  content = templatefile("ratelimit.yml.tpl", {',
    '    average = params.ratelimit_average',
    '  })',
    '}',
    '',
    'service "traefik" {',
    '  enabled = true',
    '  running = true',
    '}',
  ].join('\n'),
  includes: [
    include(LONG.module, {
      [LONG_ARG]: '/var/lib/node_exporter/textfile_collector/konfig-managed-metrics',
      scrape_interval: '15s',
    }),
    include('platform/ingress/traefik-dynamic-middlewares', {
      ratelimit_average: '200',
      ratelimit_burst: '400',
      middleware_chain_definition_document_path: LONG.path,
    }),
    include('platform/security/baseline-hardening', {}),
    // An unknown module, so the include row's destructive tint and its issue
    // sentence both render against a long module name.
    include('platform/cache/varnish-does-not-exist-in-this-organisation', {
      backend: LONG.hostname,
    }),
    // A required parameter left unset, and an arg the module has no parameter
    // for: the other two issue kinds.
    include('platform/mail/postfix-relay', { relayhosts: 'smtp.example.internal' }),
    include('platform/observability/node-exporter', { motd: '' }),
    include('platform/ingress/traefik-dynamic-middlewares', { ratelimit_average: '   ' }),
    include('platform/security/baseline-hardening', { policy_document: LONG.command }),
  ],
})

// A six-deep stack of long names, all overlapping the subject's agents.
const stack: Profile[] = [
  subject,
  profile({
    id: 'l1',
    name: 'organisation-wide-baseline-every-agent',
    selector: { requirements: [] },
    priority: 1,
  }),
  profile({
    id: 'l2',
    name: 'platform/observability/base',
    selector: { requirements: [fact('environment', 'production')] },
    priority: 5,
  }),
  profile({
    id: 'l3',
    name: 'environments/production/eu-central-1/regional-overrides',
    selector: { requirements: [fact('datacentre', 'eu-central-1')] },
    priority: 10,
  }),
  profile({
    id: 'l4',
    name: 'edge-cache-varnish-and-ratelimiting-overrides',
    selector: { requirements: [fact('role', 'edge')] },
    priority: 15,
  }),
  // Partial overlap, so the "on <agents>" second line renders with a real name
  // in it rather than a count.
  profile({
    id: 'l5',
    name: 'incident-2026-09-13-emergency-ratelimit-freeze',
    selector: { requirements: [fact('role', 'edge'), fact('datacentre', 'eu-central-1')] },
    priority: 15,
  }),
  profile({
    id: 'l6',
    name: 'single-host-pin-web-edge-07',
    selector: { requirements: [fact('environment', 'production'), fact('role', 'edge')] },
    priority: 99,
  }),
]

const DETAIL_DESTINATIONS = [
  '/profiles',
  '/source',
  '/profiles/$profileId',
  '/agents/$agentId',
  '/modules',
  '/modules/$moduleId',
  '/values',
  '/documentation',
]

const detail: Omit<PageCase, 'name' | 'width'> = {
  path: '/profiles/p1',
  component: ProfileDetail,
  destinations: DETAIL_DESTINATIONS,
  seed: (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, stack)
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

// The detail page's own three non-loaded readings. The param is present in every
// one of them, so the difference is purely what the profiles query says.
const detailLoading: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    shared(client)
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

const detailNotFound: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, [])
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

const detailFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    shared(client)
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// The two partial failures that change the aside's shape: the fleet unreachable
// (which is what "applies to" and the layer order both hang off) and the modules
// unreachable (the unchecked-args sentence, at the width the section gives it).
const detailFleetFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, stack)
    client.setQueryData(moduleKeys.all, modules)
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

const detailModulesFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, stack)
    client.setQueryData(agentKeys.all, fleet)
    await client.prefetchQuery({
      queryKey: moduleKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// The layer-order panel, brought into the top 1300px of the render so it can
// actually be looked at. qlmanage crops at a fixed 1300x1300, and on the real
// subject the eight includes push "applies to" and "applied in this order" off
// the bottom of the image - so this is the same six-deep stack against a subject
// that includes nothing and declares no document. Nothing in either panel reads
// the includes or the document, so what is on screen is the real thing.
const layersSubject = profile({
  id: SUBJECT_ID,
  name: 'Web-Tier-Prod',
  selector: EDGE,
  priority: 10,
  document: '',
  document_path: 'environments/production/eu-central-1/profiles/web-tier-prod.hcl',
  includes: [],
})

const detailLayers: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    shared(client)
    client.setQueryData(profileKeys.all, [layersSubject, ...stack.slice(1)])
    client.setQueryData(moduleKeys.all, modules)
    client.setQueryData(agentKeys.all, fleet)
  },
}

describe('profiles layout', () => {
  // Economical on purpose: one wide render and one 560px render per page, plus
  // the detail page's failed reading. The other cases this file can build
  // (empty, no-matches, loading, not-found, the two partial failures) are left
  // wired up above and out of the table - a page that clips does it with data
  // in it, and re-adding a name here is a one-line edit.
  it.each([
    ['profiles-desktop', list, undefined],
    ['profiles-narrow', list, 560],
    ['profile-detail-desktop', detail, undefined],
    ['profile-detail-narrow', detail, 560],
    ['profile-detail-failed', detailFailed, undefined],
    ['profile-detail-layers', detailLayers, undefined],
    ['profile-detail-layers-narrow', detailLayers, 560],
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
