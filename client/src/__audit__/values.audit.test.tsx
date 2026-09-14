import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, Value } from '@/lib/api/types'
import { Braces } from 'lucide-react'
import { ListBody, ListCard } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { agentKeys } from '@/features/agents/queries'
import { valueKeys } from '@/features/values/queries'
import { View as ValuesList } from '@/features/values/views/View'
import { View as ValueDetail } from '@/features/values/views/Detail'

// Writes the values list and one value's detail page to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Why this file installs a `document` and a `window` before the harness runs.
//
// The harness navigates to the literal route path, so a detail page's location
// is `/values/$valueId` and the param's value is the string `$valueId`. That
// works in a browser and not on a server: router-core's `beforeLoad` takes a
// server-only branch that rebuilds the current location from its own params
// (`buildLocation({ to: pathname, params: true })`), the rebuild percent-encodes
// the `$` back to `%24`, the two hrefs no longer agree and the router answers
// 307 with no matches at all. The page then renders as the empty string - which
// in this harness looks exactly like a page with no layout bugs, and is the one
// failure mode the whole method exists to avoid. Probed: `/values` renders
// 29kB, `/values/$valueId` rendered 0 chars and `statusCode` 307.
//
// `isServer` is `typeof document === 'undefined'`, so defining the document is
// what puts the router on its browser path, where the location is taken as
// given. `window` has to come with it: the same branch reads `window?.origin`,
// and optional chaining does not save an undeclared identifier. Both are the
// smallest thing that satisfies those reads - harness.tsx already installs the
// same `document` around its render for lib/auth's `document.cookie`, and this
// only widens that to the router's own construction.
//
// The harness's own fix would be a separate `entry`/`params` on PageCase so a
// detail page can be mounted at `/values/$valueId` and visited at
// `/values/v-detail`. That file is shared, so this is reported rather than
// edited.
if (!('document' in globalThis)) {
  Object.defineProperty(globalThis, 'document', {
    value: { cookie: '' },
    configurable: true,
  })
}
if (!('window' in globalThis)) {
  Object.defineProperty(globalThis, 'window', {
    value: { origin: 'http://localhost' },
    configurable: true,
  })
}
// And `self`, for the same reason: with a document in scope router-core parks
// itself on `self.__TSR_ROUTER__`.
if (!('self' in globalThis)) {
  Object.defineProperty(globalThis, 'self', { value: globalThis, configurable: true })
}

// A value set is arbitrary operator-authored key/value data, so it is the least
// bounded content in the product. Every shape below is one the controlplane
// really produces.
const sel = (
  ...reqs: {
    fact: string
    operator: 'equals' | 'in' | 'matches'
    value?: string
    values?: string[]
  }[]
) => ({ requirements: reqs }) as Value['selector']

const value = (over: Partial<Value>): Value =>
  ({
    id: crypto.randomUUID(),
    name: 'edge-runtime',
    selector: sel({ fact: 'role', operator: 'equals', value: 'edge' }),
    data: {},
    priority: 10,
    created_at: '2026-08-02T09:11:00Z',
    updated_at: '2026-09-13T18:42:07Z',
    ...over,
  }) as Value

const agent = (name: string, facts: Record<string, string>): Agent =>
  ({
    id: crypto.randomUUID(),
    name,
    status: 'online',
    last_seen: '2026-09-14T08:14:22Z',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    facts,
  }) as Agent

const fleet: Agent[] = [
  // The one agent the detail set's three-requirement selector actually
  // matches, so the "applies to" card renders its list rather than its empty
  // reading, and the clash notes read as real overrides rather than as
  // declaration overlaps.
  agent(LONG.hostname, {
    role: 'edge',
    environment: 'production',
    datacentre: 'eu-central-1',
    'kubernetes.io/cluster-service-account-name': 'konfig-edge-dynamic-configuration-reloader-sa',
  }),
  agent('db-primary-02.eu-central-1.prod.internal', {
    role: 'database',
    environment: 'production',
    datacentre: 'eu-central-1',
  }),
  agent('build-01', { role: 'build', environment: 'staging' }),
]

// The thirty-line YAML document: formatting is part of the value, so the pane
// has to keep the newlines and scroll inside itself.
const YAML = `http:
  middlewares:
    ratelimit-standard:
      rateLimit:
        average: 100
        burst: 50
        period: 1s
        sourceCriterion:
          ipStrategy:
            depth: 2
            excludedIPs:
              - 10.4.19.0/24
              - 2a02:26f0:1700:19::/64
    compress-default:
      compress:
        excludedContentTypes:
          - text/event-stream
          - application/grpc
    headers-security:
      headers:
        stsSeconds: 31536000
        stsIncludeSubdomains: true
        stsPreload: true
        forceSTSHeader: true
        contentTypeNosniff: true
        browserXssFilter: true
        referrerPolicy: strict-origin-when-cross-origin
        customRequestHeaders:
          X-Forwarded-Proto: https
  routers:
    dashboard:
      rule: Host(\`traefik.eu-central-1.prod.internal\`)
      middlewares:
        - headers-security@file
        - ratelimit-standard@file`

// An opaque token with no break opportunity at all: 400 characters of base64,
// which is the case `break-words` alone cannot help and a width cap has to.
const BLOB = 'eJyVk1tvmzAUx7/KkZ+TQEhCEqRJU5tsatVWlZL2YZomZHAIagAPTNJs2nefTUJz6ct'
  .repeat(6)
  .slice(0, 400)

// A sixty-character key name, which is the widest identifier an operator can
// reasonably write, and the one that decides the key column's width.
const LONG_KEY = 'TRAEFIK_DYNAMIC_CONFIGURATION_MIDDLEWARE_RATELIMIT_FILE_PATH'

// The set the detail page renders. Deliberately every awkward reading at once:
// a sealed box, a document, an unbroken blob, an empty string, a json `null`
// (which reaches the page as a non-string and renders as `not text`), and the
// sixty-character key.
//
// `$valueId` as the id, because the harness navigates to the literal route path
// and the router therefore parses `$valueId` as the param's value. The
// alternative - a second route with a concrete path - would not be the route
// the page actually runs on.
const DETAIL_ID = '$valueId'

const detailSet = value({
  id: DETAIL_ID,
  name: 'traefik-dynamic-configuration-eu-central-1',
  priority: 40,
  selector: sel(
    { fact: 'role', operator: 'equals', value: 'edge' },
    { fact: 'environment', operator: 'equals', value: 'production' },
    // A single unbroken sixty-character token, as the task calls out.
    {
      fact: 'kubernetes.io/cluster-service-account-name',
      operator: 'equals',
      value: 'konfig-edge-dynamic-configuration-reloader-sa',
    },
  ),
  data: {
    API_BASE_URL: 'https://api.eu-central-1.prod.internal:8443/v2',
    TRAEFIK_DYNAMIC_CONFIG: YAML,
    // The ciphertext body is a marker string rather than more base64, so
    // grepping the rendered .html for it is a decisive answer to "did any
    // sealed content reach the DOM" - a base64 body would share prefixes with
    // STATIC_ASSET_INTEGRITY below, which is rendered legitimately.
    SESSION_SIGNING_KEY: `ENC[AES256_GCM,data:SEALEDCIPHERTEXTMUSTNEVERREACHTHEDOM${'0123456789'.repeat(12)},iv:9f2c4a7e,tag:1b83d5604fa219c8,type:str]`,
    STATIC_ASSET_INTEGRITY: BLOB,
    FEATURE_FLAG_OVERRIDES: '',
    [LONG_KEY]: '/etc/traefik/dynamic/middlewares-ratelimit.yml',
    DEPRECATED_UPSTREAM: null as unknown as string,
    NODE_EXPORTER_TEXTFILE_DIR: 'file:///var/lib/node_exporter/textfile_collector',
    OTEL_EXPORTER_OTLP_HEADERS: 'env://OTEL_EXPORTER_OTLP_HEADERS',
  },
})

// The set that overrides two of the above on an agent both match, so the clash
// note under a key is rendered rather than reasoned about.
const overriding = value({
  id: 'v-override',
  name: 'traefik-dynamic-configuration-eu-central-1-emergency-override',
  priority: 90,
  selector: sel({ fact: 'role', operator: 'equals', value: 'edge' }),
  data: {
    API_BASE_URL: 'https://api-failover.eu-central-1.prod.internal:8443/v2',
    [LONG_KEY]: '/etc/traefik/dynamic/override.yml',
  },
})

// Six sets for the list: a long name, a long selector, many keys, one with no
// keys at all, and two short ones so the same layout can be read both ways.
const sets: Value[] = [
  detailSet,
  overriding,
  value({
    id: 'v3',
    name: 'observability-node-exporter-textfile-collector-defaults',
    priority: 20,
    selector: sel(
      { fact: 'environment', operator: 'in', values: ['production', 'staging', 'canary'] },
      { fact: 'datacentre', operator: 'matches', value: 'eu-central-*' },
    ),
    data: Object.fromEntries(
      [
        'NODE_EXPORTER_TEXTFILE_DIR',
        'NODE_EXPORTER_WEB_LISTEN_ADDRESS',
        'NODE_EXPORTER_COLLECTOR_SYSTEMD',
        'NODE_EXPORTER_COLLECTOR_PROCESSES',
        'NODE_EXPORTER_LOG_LEVEL',
        'PROMETHEUS_REMOTE_WRITE_URL',
        'PROMETHEUS_SCRAPE_INTERVAL',
      ].map((key) => [key, 'x']),
    ),
  }),
  // No keys: the dash reading in the preview cell.
  value({ id: 'v4', name: 'reserved-empty', priority: 5, data: {}, selector: sel() }),
  value({
    id: 'v5',
    name: 'db-tuning',
    priority: 30,
    selector: sel({ fact: 'role', operator: 'equals', value: 'database' }),
    data: { SHARED_BUFFERS: '8GB', WORK_MEM: '64MB' },
  }),
  // A selector that matches no agent in the fleet, so the "0 agents" reading is
  // on screen too.
  value({
    id: 'v6',
    name: 'canary-only',
    priority: 15,
    selector: sel({ fact: 'environment', operator: 'equals', value: 'canary' }),
    data: { [LONG_KEY]: 'y', CANARY_WEIGHT: '5' },
  }),
]

// The same set cut down to the four keys whose rendering is the question, so
// they land inside the top 1300px that `qlmanage -t` actually draws: the sealed
// box, the 400-character blob, the thirty-line document, and one document long
// enough to trip VALUE_RENDER_LIMIT. On the nine-key set they sort below the
// fold.
const awkward = value({
  id: DETAIL_ID,
  name: detailSet.name,
  priority: detailSet.priority,
  selector: detailSet.selector,
  data: {
    SESSION_SIGNING_KEY: detailSet.data.SESSION_SIGNING_KEY,
    STATIC_ASSET_INTEGRITY: BLOB,
    TRAEFIK_DYNAMIC_CONFIG: YAML,
    // Past VALUE_RENDER_LIMIT, so the "showing the first 4,000 of N
    // characters" note is on screen under a pane that is already capped.
    TRAEFIK_DYNAMIC_CONFIG_FULL: `${YAML}\n${YAML}\n${YAML}\n${YAML}\n${YAML}`,
  },
})

const LIST_DESTINATIONS = [
  '/values/$valueId',
  '/agents',
  '/profiles',
  '/modules',
  '/documentation',
] as const
const DETAIL_DESTINATIONS = [
  '/values',
  '/agents/$agentId',
  '/profiles',
  '/modules',
  '/documentation',
] as const

const list: Omit<PageCase, 'name' | 'width'> = {
  path: '/values',
  component: ValuesList,
  destinations: LIST_DESTINATIONS,
  seed: (client) => {
    client.setQueryData(valueKeys.all, sets)
    client.setQueryData(agentKeys.all, fleet)
  },
}

const listEmpty: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: (client) => {
    client.setQueryData(valueKeys.all, [])
    client.setQueryData(agentKeys.all, fleet)
  },
}

// The no-matches reading, which cannot be reached by seeding: the search text
// is component state and JavaScript does not run in this harness. So the
// table's chrome is rendered around ListBody in the state the page puts it in
// once a filter keeps nothing - the real ListBody, the real Table, and the same
// eight columns - which is the panel whose wrapping is the question here.
function NoMatches() {
  return (
    <ListCard>
      <Table>
        <TableHeader>
          <TableRow className="border-b border-border hover:bg-transparent">
            <TableHead>name</TableHead>
            <TableHead>keys</TableHead>
            <TableHead>selector</TableHead>
            <TableHead className="text-right">agents</TableHead>
            <TableHead className="text-right">priority</TableHead>
            <TableHead className="text-right">overridden</TableHead>
            <TableHead>updated</TableHead>
            <TableHead aria-hidden className="w-10" />
          </TableRow>
        </TableHeader>
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered
          colSpan={8}
          subject="values"
          empty={{ icon: Braces, title: 'no values yet', hint: 'unreached in this state.' }}
        >
          {null}
        </ListBody>
      </Table>
    </ListCard>
  )
}

const listNoMatches: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  component: NoMatches,
}

const listFailed: Omit<PageCase, 'name' | 'width'> = {
  ...list,
  seed: async (client) => {
    client.setQueryData(agentKeys.all, fleet)
    await client.prefetchQuery({
      queryKey: valueKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

const detail: Omit<PageCase, 'name' | 'width'> = {
  path: '/values/$valueId',
  component: ValueDetail,
  destinations: DETAIL_DESTINATIONS,
  seed: (client) => {
    client.setQueryData(valueKeys.all, sets)
    client.setQueryData(agentKeys.all, fleet)
  },
}

const detailAwkward: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    client.setQueryData(valueKeys.all, [awkward, overriding])
    client.setQueryData(agentKeys.all, fleet)
  },
}

// The fleet down, with the value set itself fine: the aside's error panel, and
// the meta line and clash notes in their conditional wording.
const detailFleetFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    client.setQueryData(valueKeys.all, sets)
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

const detailLoading: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    client.setQueryData(agentKeys.all, fleet)
  },
}

// A successful read holding no match: this feature has no per-value endpoint,
// so that is how a value that is genuinely gone arrives (see queries.ts).
const detailMissing: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: (client) => {
    client.setQueryData(valueKeys.all, [])
    client.setQueryData(agentKeys.all, fleet)
  },
}

const detailFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detail,
  seed: async (client) => {
    client.setQueryData(agentKeys.all, fleet)
    await client.prefetchQuery({
      queryKey: valueKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

describe('values layout', () => {
  it.each([
    ['values-desktop', list, undefined],
    ['values-narrow', list, 560],
    ['values-empty', listEmpty, undefined],
    ['values-empty-narrow', listEmpty, 560],
    ['values-no-matches', listNoMatches, undefined],
    ['values-no-matches-narrow', listNoMatches, 560],
    ['values-failed', listFailed, undefined],
    ['values-failed-narrow', listFailed, 560],
    ['value-detail-desktop', detail, undefined],
    ['value-detail-narrow', detail, 560],
    ['value-detail-keys-desktop', detailAwkward, undefined],
    ['value-detail-keys-narrow', detailAwkward, 560],
    ['value-detail-fleet-failed', detailFleetFailed, undefined],
    ['value-detail-fleet-failed-narrow', detailFleetFailed, 560],
    ['value-detail-loading', detailLoading, undefined],
    ['value-detail-missing', detailMissing, undefined],
    ['value-detail-failed', detailFailed, undefined],
    ['value-detail-failed-narrow', detailFailed, 560],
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
