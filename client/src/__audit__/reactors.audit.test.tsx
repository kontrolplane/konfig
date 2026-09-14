import { describe, it } from 'vitest'
import { Zap } from 'lucide-react'
import { writePage, LONG, type PageCase } from './harness'
import type { Reactor } from '@/lib/api/types'
import { reactorKeys } from '@/features/reactors/queries'
import { View as ReactorList } from '@/features/reactors/views/View'
import { View as ReactorDetail } from '@/features/reactors/views/Detail'
import { ListBody, ListCard, ListSearch } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'

// Writes the reactors list and a reactor's detail page to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Every field on a reactor is unbounded, and these are the shapes that find
// clipping. The webhook url is a real Slack-style endpoint (structured: it can
// break at a `/`); the selector and the fact path are single unbroken tokens
// with no break opportunity at all, which is the harder case.
const WEBHOOK =
  'https://hooks.kontrolplane.example/services/T04A9KQ2N7/B07XG5H1Z4LQ/9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9'
const FUNCTION = 'platform_observability_node_exporter_restart_and_verify'
const FACT = 'facts.network.interfaces.eth0.addresses.broadcast_address'

const reactor = (over: Partial<Reactor>): Reactor =>
  ({
    id: crypto.randomUUID(),
    name: 'restart-traefik',
    category: 'beacon',
    event: 'service_down',
    action: 'converge',
    created_at: '2026-08-02T11:04:19Z',
    updated_at: '2026-09-14T08:14:22Z',
    ...over,
  }) as Reactor

// Six rules, each carrying one of the shapes a konfig.hcl really produces.
const reactors: Reactor[] = [
  reactor({
    id: 'r1',
    name: 'restart-node-exporter-on-observability-edge-fleet-eu-central-1',
    category: 'state',
    event: 'result',
    action: 'converge',
  }),
  reactor({
    id: 'r2',
    name: 'page-security-oncall',
    category: 'beacon',
    event: 'file_changed',
    action: 'webhook',
    webhook_url: WEBHOOK,
    args: { selector: LONG.selector },
  }),
  reactor({
    id: 'r3',
    name: 'verify-exporter',
    category: 'job',
    event: 'returned',
    action: 'run',
    function: FUNCTION,
  }),
  reactor({
    id: 'r4',
    name: 'reconverge-edge',
    category: 'config',
    event: '',
    action: 'converge',
    args: { selector: LONG.selector, fact: FACT },
  }),
  reactor({
    id: 'r5',
    name: 'quarantine-on-drift',
    category: 'state',
    event: 'result',
    action: 'quarantine_and_notify_security_oncall',
  }),
  reactor({
    id: 'r6',
    name: 'warn-on-disk',
    category: 'beacon',
    event: 'disk_low',
    action: 'run',
    function: 'command',
  }),
]

const LIST_DESTINATIONS = ['/reactors/$reactorId', '/documentation'] as const

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/reactors',
  component: ReactorList,
  destinations: LIST_DESTINATIONS,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, reactors)
  },
}

const empty: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [])
  },
}

const failed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    await client.prefetchQuery({
      queryKey: reactorKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

const loading: Omit<PageCase, 'name' | 'width'> = { ...base, seed: undefined }

// The no-matches reading, which cannot be reached through View: the search text
// is component state and this harness runs no JavaScript, so `query` is always
// ''. This stands the same ListBody in the same Table, with the same colSpan and
// the same header widths, and drives `filtered` directly - so the panel itself
// is a real render at a real width even though the typing that produces it is
// not.
function NoMatches() {
  return (
    <div>
      <ListSearch value="disk_low" onChange={() => {}} placeholder="search reactors" />
      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>when this event</TableHead>
              <TableHead>do this</TableHead>
              <TableHead>updated</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <ListBody
            state={{ isPending: false, isError: false }}
            rows={0}
            filtered
            colSpan={5}
            subject="reactors"
            empty={{ icon: Zap, title: 'no reactors yet', hint: 'unused in this reading' }}
          />
        </Table>
      </ListCard>
    </div>
  )
}

// The detail page, on a static route.
//
// The harness uses one string for both the route path and the history entry,
// and a location segment beginning with `$` is parsed as a parameter too - so
// `/reactors/$reactorId` matches nothing at all and the page renders as the
// empty string, which is what "no clipping" looks like. Probed: every static
// path resolves `useParams({ strict: false })` to `{}`, so the page's
// `reactorId` is undefined and its lookup is `r.id === undefined`. The seeded
// reactor therefore carries that id: the only thing the page does with the
// param is find the entity, so this renders exactly the loaded page while the
// not-found case below (a real id) still misses on purpose.
const DETAIL_ID = undefined as unknown as string

const detailBase: Omit<PageCase, 'name' | 'width'> = {
  path: '/reactors/detail',
  component: ReactorDetail,
  destinations: ['/automation', '/events', '/documentation'],
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [
      reactor({
        id: DETAIL_ID,
        name: 'page-security-oncall-on-tripwire-file-change-eu-central-1',
        category: 'beacon',
        event: 'file_changed',
        action: 'webhook',
        webhook_url: WEBHOOK,
        args: {
          selector: LONG.selector,
          fact: FACT,
          payload_template:
            '{"text":"{{ .Event.Category }}.{{ .Event.Event }} on {{ .Agent.Name }}","channel":"#security-oncall"}',
          headers: {
            'X-Konfig-Signature': LONG.sha,
            'Content-Type': 'application/json',
            'User-Agent':
              'konfig-controlplane/1.14.2 (+https://kontrolplane.example/docs/webhooks)',
          },
          retries: 3,
          timeout_seconds: 10,
          include_facts: ['role', 'environment', 'datacentre', 'kernel_version'],
        },
      }),
    ])
  },
}

// A run reactor whose function konfig cannot dispatch, on an org-scoped
// category: the reading that stacks three warnings under the chain at once.
const detailRun: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [
      reactor({
        id: DETAIL_ID,
        name: 'reconverge-observability-edge-fleet',
        category: 'config',
        event: 'synced',
        action: 'run',
        function: FUNCTION,
        args: { selector: LONG.selector, fact: FACT },
      }),
    ])
  },
}

// An action from a newer controlplane, with no args at all.
const detailUnknown: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [
      reactor({
        id: DETAIL_ID,
        name: 'quarantine-on-drift',
        category: 'state',
        event: 'result',
        action: 'quarantine_and_notify_security_oncall',
      }),
    ])
  },
}

// A sizeable args payload, for the one question the DetailGrid cannot answer
// from the three-key case: CodeBlock has no max-height, so args is the only tile
// whose height is the operator's data.
const detailBigArgs: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [
      reactor({
        id: DETAIL_ID,
        name: 'forward-every-state-result-to-the-warehouse',
        category: 'state',
        event: 'result',
        action: 'webhook',
        webhook_url: WEBHOOK,
        args: {
          selector: LONG.selector,
          fact: FACT,
          fields: Object.fromEntries(
            Array.from({ length: 24 }, (_, i) => [
              `field_${String(i).padStart(2, '0')}`,
              `{{ .Event.Payload.metrics.series_${i}.value }}`,
            ]),
          ),
          include_facts: ['role', 'environment', 'datacentre', 'kernel_version', 'ip'],
        },
      }),
    ])
  },
}

const detailLoading: Omit<PageCase, 'name' | 'width'> = { ...detailBase, seed: undefined }

const detailNotFound: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [reactor({ id: 'someone-else' })])
  },
}

const detailFailed: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: async (client) => {
    await client.prefetchQuery({
      queryKey: reactorKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

describe('reactors layout', () => {
  it.each([
    ['reactors-desktop', base, undefined],
    ['reactors-narrow', base, 560],
    ['reactors-empty', empty, undefined],
    ['reactors-empty-narrow', empty, 560],
    ['reactors-failed', failed, undefined],
    ['reactors-failed-narrow', failed, 560],
    ['reactors-loading', loading, undefined],
    ['reactors-nomatches', { ...base, component: NoMatches }, undefined],
    ['reactors-nomatches-narrow', { ...base, component: NoMatches }, 560],
    ['reactor-detail-desktop', detailBase, undefined],
    ['reactor-detail-narrow', detailBase, 560],
    ['reactor-detail-run', detailRun, undefined],
    ['reactor-detail-run-narrow', detailRun, 560],
    ['reactor-detail-unknown', detailUnknown, undefined],
    ['reactor-detail-unknown-narrow', detailUnknown, 560],
    ['reactor-detail-bigargs', detailBigArgs, undefined],
    ['reactor-detail-loading', detailLoading, undefined],
    ['reactor-detail-notfound', detailNotFound, undefined],
    ['reactor-detail-failed', detailFailed, undefined],
    ['reactor-detail-failed-narrow', detailFailed, 560],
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
// design - they answer "is anything cut off". These answer the opposite
// question, "does anything wrap that shouldn't": the reactors a konfig.hcl
// really holds, short hyphenated names and three-word actions, with one long
// row kept for contrast so the column balance is still under load.
const typicalReactors: Reactor[] = [
  reactor({
    id: 't1',
    name: 'restart-traefik',
    category: 'beacon',
    event: 'service_down',
    action: 'converge',
  }),
  reactor({
    id: 't2',
    name: 'nightly-patch',
    category: 'state',
    event: 'result',
    action: 'run',
    function: 'patch.apply',
    args: { selector: 'role=web' },
  }),
  reactor({
    id: 't3',
    name: 'web-tier-restart',
    category: 'job',
    event: 'returned',
    action: 'run',
    function: 'service.restart',
  }),
  reactor({
    id: 't4',
    name: 'notify-oncall',
    category: 'config',
    event: 'synced',
    action: 'webhook',
    webhook_url: 'https://hooks.kontrolplane.example/alerts',
  }),
  reactor({
    id: 't5',
    name: 'reconverge-edge',
    category: 'beacon',
    event: 'disk_low',
    action: 'converge',
  }),
  // The one long row, so the balance is judged with a pathological value in the
  // table rather than only without one.
  reactor({
    id: 't6',
    name: 'restart-node-exporter-on-observability-edge-fleet-eu-central-1',
    category: 'state',
    event: 'result',
    action: 'run',
    function: FUNCTION,
  }),
]

const typicalList: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, typicalReactors)
  },
}

// A reactor as most of them are: a short name, a known action, a dotted
// function and two args. Every Field label/value pair here is short, which is
// the case the grid-cols-kv Field has to keep on one line.
const typicalDetail: Omit<PageCase, 'name' | 'width'> = {
  ...detailBase,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, [
      reactor({
        id: DETAIL_ID,
        name: 'nightly-patch',
        category: 'state',
        event: 'result',
        action: 'run',
        function: 'patch.apply',
        args: { selector: 'role=web', version: '1.24.0', timeout_seconds: 30 },
      }),
    ])
  },
}

describe('reactors wrapping quality', () => {
  it.each([
    ['reactors-typical-desktop', typicalList, undefined],
    ['reactors-typical-1024', typicalList, 1024],
    ['reactor-detail-typical-desktop', typicalDetail, undefined],
    ['reactor-detail-typical-1024', typicalDetail, 1024],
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

// The floors' own case: every row short, so the two min-w-56 floors (the name
// and the effect cell) are the only things setting those columns' widths. This
// is where an over-wide floor would show as a gap (§8 defect 6) rather than
// being hidden behind one long row's max-content.
const shortList: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    client.setQueryData(reactorKeys.all, typicalReactors.slice(0, 5))
  },
}

describe('reactors floors against short rows', () => {
  it('writes reactors-short-desktop', async () => {
    await writePage({ ...shortList, name: 'reactors-short-desktop' }, OUT)
  })
})
