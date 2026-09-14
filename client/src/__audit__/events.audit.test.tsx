import { describe, it, vi } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, FleetEvent } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { EMPTY_TAIL, type EventStream } from '@/features/events/stream'
import { Dialog } from '@/components/ui/dialog'
import { EventDetail } from '@/features/events/components/EventDialog'
import { View } from '@/features/events/views/View'

// Writes the events live feed to .html for a WebKit render. Not an assertion
// test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The feed is the one page in the console with no queries.ts: its rows come
// from an EventSource opened in an effect, and neither effects nor EventSource
// exist under renderToStaticMarkup - so seeding a QueryClient cannot put a row
// on screen. `useEventStream` is stubbed instead of the page being rebuilt out
// of its parts here, so what is rendered is the real View: its header, its
// FleetFlow, the real EventFilters, the real StreamNotice and StreamBadge and
// the real table, in the real order. Only the connection is fake.
//
// `importOriginal` rather than a whole-module factory: View also imports
// `feedReading` and the table imports `MAX_EVENTS`, and stubbing those would be
// auditing something other than this page.
const feed = vi.hoisted(() => ({ current: null as EventStream | null }))

vi.mock('@/features/events/stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/events/stream')>()
  return { ...actual, useEventStream: () => feed.current }
})

function stream(fields: Partial<EventStream>): EventStream {
  return {
    ...EMPTY_TAIL,
    status: 'live',
    everOpened: true,
    held: 0,
    paused: false,
    pause: () => {},
    resume: () => {},
    clear: () => {},
    reconnect: () => {},
    ...fields,
  }
}

const event = (fields: Partial<FleetEvent>): FleetEvent => ({
  id: crypto.randomUUID(),
  category: 'state',
  name: 'result',
  agent_id: LONG.hostname,
  timestamp: '2026-09-14T08:14:22Z',
  ...fields,
})

// A converge report: the summary line describe() lifts, then the per-resource
// lines only the dialog renders.
const CONVERGE = [
  'summary: 3 changed, 0 failed, 0 skipped, 31 unchanged',
  `file.${LONG.path}: applied`,
  `service.traefik: applied (restarted after ${LONG.path} changed)`,
].join('\n')

// A command's stdout. Long enough that describe() clips it at 240 characters
// and appends its "(N more)" note, which is the longest string this column can
// be handed.
const STDOUT = [
  `+ ${LONG.command}`,
  'Job for traefik.service failed because the control process exited with error code.',
  'See "systemctl status traefik.service" and "journalctl -xeu traefik.service" for details.',
  ...Array.from(
    { length: 20 },
    (_, i) =>
      `sep 14 08:14:${String(i).padStart(2, '0')} ${LONG.hostname} traefik[2481]: level=error msg="failed to load configuration" file=${LONG.path}`,
  ),
].join('\n')

const rows: FleetEvent[] = [
  // The converge summary, on the longest hostname the fleet has.
  event({ data: { status: 'completed', result: CONVERGE } }),
  // A command return whose detail is 240 characters of stdout plus the clip
  // note, and whose status word is off the wire.
  event({
    category: 'job',
    name: 'returned',
    data: { status: 'failed', result: STDOUT, error: `command exited 1: ${LONG.command}` },
  }),
  // A long error sentence: prose, with spaces in it, which must break at them.
  event({
    category: 'job',
    name: 'returned',
    data: { status: 'failed', error: `${LONG.error} (${LONG.command})` },
  }),
  // An event type this console does not know, which falls to describe()'s
  // key=value fallback - four pairs, every value somebody else's.
  event({
    category: 'compliance',
    name: 'cve_scan_completed',
    data: {
      scanner: 'trivy',
      finding: LONG.cve,
      module: LONG.module,
      selector: LONG.selector,
      status: 'needs_review_by_platform_engineering',
    },
  }),
  // Emitted by the controlplane for itself: no agent at all. `agent_id: ''` is
  // the shape that is not `undefined`.
  event({
    category: 'config',
    name: 'synced',
    agent_id: '',
    data: {
      sha: LONG.sha,
      counts: { profiles: { created: 2, updated: 11 }, values: { updated: 3 } },
    },
  }),
  // A beacon: a short sentence in the widest column, which is what the column
  // holds most of the time.
  event({ category: 'beacon', name: 'file_changed', data: { path: LONG.path } }),
  // The longest event name and the longest status word side by side in the
  // event column - both pills carrying the controlplane's own words.
  event({
    category: 'orchestration',
    name: 'completed',
    agent_id: '',
    data: {
      orchestration: 'platform-observability-rollout-eu-central',
      status: 'partially_completed_with_failures',
      failed_step: 'restart-node-exporter-on-edge',
    },
  }),
  // A converge that changed nothing, so the hide-unchanged toggle is on screen.
  event({
    data: { status: 'completed', result: 'summary: 0 changed, 0 failed, 0 skipped, 34 unchanged' },
  }),
]

const agents = [{ id: LONG.hostname, status: 'online' }] as unknown as Agent[]

const DESTINATIONS = [
  '/agents',
  '/jobs',
  '/automation',
  '/access/organisation',
  '/documentation',
] as const

// One case per reading, with the same page around it every time.
function page(
  name: string,
  width: number | undefined,
  feedState: EventStream,
  fleet: Agent[] = agents,
): PageCase {
  return {
    name,
    width,
    path: '/events',
    destinations: DESTINATIONS,
    seed: (client) => client.setQueryData(agentKeys.all, fleet),
    component: () => {
      feed.current = feedState
      return <View />
    },
  }
}

const full = stream({ events: rows, dropped: 1_284 })

const readings: [string, EventStream, Agent[]][] = [
  // Rows with a dead stream behind them: the StreamNotice above a full table.
  ['events-dropped-notice', stream({ events: rows, status: 'reconnecting' }), agents],
  // Connecting with nothing in hand: the skeleton and the "connecting…" badge.
  ['events-connecting', stream({ status: 'connecting', everOpened: false }), agents],
  // Never answered: the error reading.
  ['events-unreachable', stream({ status: 'reconnecting', everOpened: false }), agents],
  // Opened, dropped, and holding nothing: the dropped panel.
  ['events-dropped-empty', stream({ status: 'reconnecting' }), agents],
  // Live and quiet, with agents enrolled: "waiting for events".
  ['events-quiet', stream({}), agents],
  // Live and quiet with no agents at all, which is the one cause an empty feed
  // has that the page can name.
  ['events-quiet-no-agents', stream({}), []],
  // Paused with a buffer, which puts "N held" and the paused badge in the
  // header beside three other controls.
  ['events-paused', stream({ events: rows, paused: true, held: 3_412 }), agents],
]

// The dialog one row opens, in the dialog's own frame.
//
// EventDialog itself cannot be mounted here (§2: a Radix portal does not render
// under renderToStaticMarkup), and what it holds is the two panes with the
// least bounded content on the page - so its body is rendered inside the same
// `sm:max-w-5xl` card the DialogContent gives it, the way the agent tasks audit
// renders its dry-run report. The dialog's own chrome (the overlay, the close
// button, the padding) is not what is under test; the panes are.
//
// The `Dialog` around each one is context, not layout: DialogTitle reads the
// dialog's id off it and throws without it, and the Dialog root renders its
// children in place - it is DialogContent that portals, which is why it is not
// here.
function Dialogs() {
  const cases = [
    // The plain `pre` holding a whole command's stdout: 23 lines of journal
    // output, which is what the pane's own wrapping has to survive. The
    // category is one the console has no report reader for, so this is the
    // branch that renders the text itself rather than StateReport.
    event({
      category: 'compliance',
      name: 'cve_scan_completed',
      data: { status: 'failed', result: STDOUT },
    }),
    // A converge report: the structured pane, with the longest resource ids.
    rows[0],
    // A failed command: 20 lines of stdout in the plain `pre`, and the payload
    // beside it carrying the same text as a field.
    rows[1],
    // An event type the console has no sentence for, so the left pane holds
    // describe()'s key=value fallback rather than a report.
    rows[3],
    // No agent, and a payload of nested objects.
    rows[4],
  ]
  return (
    <div className="space-y-6">
      {cases.map((one) => (
        <div
          key={one.id}
          className="w-full max-w-5xl space-y-4 rounded-xl bg-card p-6 ring-1 ring-foreground/10"
        >
          <Dialog open>
            <EventDetail event={one} />
          </Dialog>
        </div>
      ))}
    </div>
  )
}

describe('events feed layout', () => {
  it.each([
    ['events-desktop', undefined],
    ['events-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(page(name as string, width as number | undefined, full), OUT)
  })

  it.each(readings)('writes %s', async (name, feedState, fleet) => {
    await writePage(page(name, undefined, feedState, fleet), OUT)
    await writePage(page(`${name}-narrow`, 560, feedState, fleet), OUT)
  })

  it.each([
    ['events-dialog', undefined],
    ['events-dialog-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        width: width as number | undefined,
        path: '/event',
        component: Dialogs,
      },
      OUT,
    )
  })
})

// -------------------------------------------------------------- typical rows
//
// §8: the fixture above is adversarial by design - a 36-character hostname on
// every row, a 240-character clipped stdout in the detail column - and it only
// proved nothing is clipped. This is the fleet content an operator actually
// watching the feed has, with one long row at the end for contrast.
const typicalRows: FleetEvent[] = [
  event({ category: 'agent', name: 'registered', agent_id: 'web-01', data: {} }),
  event({
    category: 'job',
    name: 'returned',
    agent_id: 'cache-03',
    data: { status: 'completed', result: 'traefik.service restarted' },
  }),
  event({
    category: 'state',
    name: 'result',
    agent_id: 'web-01',
    data: { status: 'completed', result: 'summary: 3 changed, 0 failed, 0 skipped, 31 unchanged' },
  }),
  event({
    category: 'beacon',
    name: 'file_changed',
    agent_id: 'db-02.eu-west-1',
    data: { path: '/etc/traefik/traefik.yml' },
  }),
  event({
    category: 'config',
    name: 'synced',
    agent_id: '',
    data: { sha: 'a1b2c3d', counts: { profiles: { updated: 2 } } },
  }),
  event({
    category: 'job',
    name: 'returned',
    agent_id: 'cache-03',
    data: { status: 'failed', error: 'unit traefik.service not found' },
  }),
  // The one long row, for contrast: the fallback working, not a defect.
  rows[3],
]

describe('events feed wrapping quality', () => {
  it('writes events-typical-desktop', async () => {
    await writePage(
      page('events-typical-desktop', undefined, stream({ events: typicalRows }), [
        { id: 'web-01', status: 'online' },
      ] as unknown as Agent[]),
      OUT,
    )
  })
})
