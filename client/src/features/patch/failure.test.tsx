import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import type { Agent, VulnerabilityReport } from '@/lib/api/types'
import { View } from './views/View'
import { agentKeys, agentsQuery } from '@/features/agents/queries'
import { patchKeys, vulnerabilitiesQuery } from './queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// render.test.tsx pins what this page says when the fleet answers. This file
// pins what it says when the fleet does not, which is the harder half: on a
// failed fetch `data` is undefined, `rows` is `[]`, and `totals([])` is a
// perfectly well-formed row of zeroes. Every number on the page is therefore
// available, plausible, and a claim nobody made.
//
// "security updates 0 / not reported 0" above a table of no hosts is the console
// telling an operator their fleet is clean at the exact moment it cannot see
// their fleet at all. That is the one sentence this page exists to never say, so
// it is the one asserted hardest here.

const REPORT: VulnerabilityReport = {
  enabled: true,
  source: 'https://api.osv.dev',
  inventoried_hosts: 0,
  total_hosts: 0,
  vulnerabilities: [],
} as VulnerabilityReport

const host = (id: string, facts: Record<string, string>): Agent =>
  ({ id, name: id, status: 'online', last_seen: '2026-08-26T08:00:00Z', facts }) as Agent

// `retryOnMount: false` is load-bearing rather than tidy. React Query
// optimistically resets a failed query to pending as soon as an observer mounts,
// because it intends to retry it - so without this the cache seeded below
// renders as a page still loading, and every assertion about the error state
// passes against a skeleton.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// The fleet read is failed for real rather than hand-assembled into an error
// shape: the query runs, rejects, and leaves the cache exactly as an unreachable
// controlplane would. The advisory report is seeded as a success throughout,
// because the feature gate is a separate question from the fleet read and a
// page that never rendered would make all of this vacuous.
async function render(
  fleet: Agent[] | 'failed',
  minimum = 1000,
  // The advisory half of the page, which is a separate read and therefore a
  // separate failure. Defaulted to a successful empty report so every test above
  // is about the fleet read alone.
  advisory: VulnerabilityReport | 'failed' = REPORT,
): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  if (advisory === 'failed') {
    await client.prefetchQuery({
      ...vulnerabilitiesQuery(),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(patchKeys.vulnerabilities(undefined), advisory)
  }

  if (fleet === 'failed') {
    await client.prefetchQuery({
      ...agentsQuery(),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(agentKeys.all, fleet)
  }

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: View }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/documentation' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A render thrown into the router's error boundary becomes an empty string,
  // which would satisfy every `not.toContain` below against nothing at all.
  expect(markup.length).toBeGreaterThan(minimum)
  return { markup, body: text(markup) }
}

function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

// The stat band, read as four label/value pairs. The band is the only place on
// the page where a number stands alone with nothing qualifying it, so it is the
// only place a zero cannot be walked back.
function band(body: string): Record<string, string> {
  const labels = ['security updates', 'updates pending', 'awaiting reboot', 'not reported']
  const values: Record<string, string> = {}
  for (const label of labels) {
    const at = body.indexOf(label)
    if (at === -1) continue
    // The value follows its label, and is either a run of digits or the dash.
    values[label] = body
      .slice(at + label.length)
      .trim()
      .split(' ')[0]
  }
  return values
}

describe('the patch page when the fleet could not be read', () => {
  // The assertion this whole file is for. Not "shows an em dash" as a nicety -
  // "shows no zero", because the zero is the wrong claim and the dash is merely
  // the honest way to leave the slot empty.
  it('shows an em dash in every tile, and nowhere a zero', async () => {
    const { body } = await render('failed')
    const tiles = band(body)

    expect(tiles).toEqual({
      'security updates': '—',
      'updates pending': '—',
      'awaiting reboot': '—',
      'not reported': '—',
    })
    expect(Object.values(tiles)).not.toContain('0')
  })

  // The same band with the same fleet size reporting properly: without this the
  // test above would pass against a band that renders a dash unconditionally,
  // which is its own way of telling an operator nothing.
  it('shows the real counts when the fleet does answer', async () => {
    const { body } = await render([
      host('web-01', { pending_updates: '9', security_updates: '2', reboot_required: 'true' }),
      host('db-01', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
      host('legacy-01', { role: 'legacy' }),
    ])

    expect(band(body)).toEqual({
      'security updates': '1',
      'updates pending': '1',
      'awaiting reboot': '1',
      'not reported': '1',
    })
  })

  // The "N waiting in total" caption under a tile is a sum across hosts, so on a
  // failed fetch it would read "0 waiting in total" under a dash - a number
  // contradicting the tile directly above it.
  it('drops the sub-captions rather than summing nothing', async () => {
    const { body } = await render('failed')

    expect(body).not.toContain('waiting in total')
  })

  // A failed fetch and an empty fleet are different sentences. The empty one
  // tells an operator to go and enrol an agent; on an unreachable controlplane
  // that is an instruction to fix a fleet that is probably fine.
  it('says the request failed rather than that no agents are registered', async () => {
    const { body } = await render('failed')

    expect(body).toContain('could not load the fleet')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).toContain('not a statement about anybody')
    expect(body).not.toContain('no agents are registered')
  })

  // The read polls, but a failure with no way to ask again leaves the reader
  // staring at it for the length of the interval.
  it('offers a retry on the failed fleet read', async () => {
    const { markup } = await render('failed')

    expect(markup).toMatch(/<button[^>]*>(?:(?!<\/button>).)*retry<\/button>/s)
  })

  it('offers no retry on a fleet it did read', async () => {
    const { markup } = await render([])

    expect(markup).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*retry<\/button>/s)
  })

  // ...and the first-run copy is genuinely reachable, so the assertion above is
  // about which of two states rendered rather than about a string that never
  // appears on this page at all.
  it('does say no agents are registered for a fleet that is genuinely empty', async () => {
    const { body } = await render([])

    expect(body).toContain('no agents are registered')
    expect(body).not.toContain('could not load the fleet')
  })

  // The CSV export writes the same numbers the band shows. With no rows there is
  // nothing to export, and offering the button anyway hands the operator a file
  // of zeroes they may well forward to somebody.
  it('offers no csv export of a fleet it never read', async () => {
    const { body } = await render('failed')

    expect(body).not.toContain('export csv')
  })
})

// groupRows builds its groups out of the rows it is handed, so a fact selected
// with no rows in hand returns no groups at all - and the map over them then
// emitted no skeleton, no table and no message, leaving a blank page under the
// stat band. The fix is a fallback to the ungrouped shell, which is what these
// pin: whatever the grouping, there is always a table saying which of loading,
// empty and no-matches this is.
describe('the host table shell', () => {
  it('is present for an empty fleet, so the page is never blank', async () => {
    const { body } = await render([])

    // The table's own header is the shell: an empty state that renders without
    // one is a message floating where a table should be.
    expect(body).toContain('host')
    expect(body).toContain('posture')
    expect(body).toContain('pending')
    expect(body).toContain('security')
    expect(body).toContain('no agents are registered')
  })

  // The grouping control is only offered when some host reports a groupable
  // fact, so a fleet that reports none must not render a select with nothing in
  // it - and the table shell has to stand on its own regardless.
  it('is present when the fleet reports no groupable facts at all', async () => {
    const { body } = await render([host('web-01', { pending_updates: '1' })])

    expect(body).toContain('hosts')
    expect(body).toContain('web-01')
  })

  // A fact is groupable only where it splits the fleet: one shared by every host
  // groups nothing, and one distinct on every host is a list with extra steps.
  // Three hosts across two roles is the smallest fleet where grouping is worth
  // offering, which is why the two-host case below does not get the control.
  it('offers grouping only once a fact actually splits the fleet', async () => {
    const withFacts = await render([
      host('web-01', { role: 'web', pending_updates: '1' }),
      host('web-02', { role: 'web', pending_updates: '0' }),
      host('db-01', { role: 'db', pending_updates: '0' }),
    ])
    expect(withFacts.body).toContain('group by')

    const withoutFacts = await render([host('web-01', { pending_updates: '1' })])
    expect(withoutFacts.body).not.toContain('group by')
  })

  // The blank-page bug this shell exists for, at the level a string render can
  // reach it. The selected fact is component state, so it cannot be set from
  // here; what can be pinned is the precondition that produced the blank page -
  // grouping an empty set yields no groups at all, so the view's fallback to the
  // ungrouped shell is doing real work rather than guarding an impossible case.
  it('has something to fall back to, because grouping no rows yields no groups', async () => {
    const { groupRows } = await import('./posture')

    expect(groupRows([], 'role')).toEqual([])
    // ...whereas the ungrouped call always returns the one group the shell needs.
    expect(groupRows([], '')).toHaveLength(1)
  })
})

// The five readings this feature has to keep apart, as one table.
//
// They are the whole page: patch management is a feature a deployment can leave
// off, the fleet can be enrolled but never inventoried, the advisory lookup can
// fail upstream, the request for it can fail outright, and the answer can
// genuinely be "nothing known". Three of those five - off, never scanned, and
// could not ask - are absences, and an absence rendered as an empty table reads
// as the fourth: you are fine. Which is why each is asserted here as a
// *difference* rather than as a string being present: the signature of each
// reading has to appear in its own render and in none of the other four, so a
// collapse shows up as two rows of this table agreeing.
//
// The fleet read is held successful throughout. What it says when it fails is
// the subject of the describes above, and it is a different panel.
describe('what the page says with no advisories to show', () => {
  const FLEET = [
    host('web-01', { pending_updates: '9', security_updates: '2', reboot_required: 'false' }),
    host('db-01', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
  ]

  const report = (fields: Partial<VulnerabilityReport>): VulnerabilityReport =>
    ({
      enabled: true,
      source: 'https://api.osv.dev',
      inventoried_hosts: 2,
      total_hosts: 2,
      vulnerabilities: [],
      ...fields,
    }) as VulnerabilityReport

  // Each reading's own sentence, and nobody else's.
  const SIGNATURES = {
    disabled: 'page not found',
    unasked: 'advisory data could not be loaded',
    'not scanned': 'no host has reported a package inventory yet',
    'lookup failed': 'the advisory lookup did not complete',
    clean: 'nothing known against the packages',
    vulnerable: 'CVE-2026-1234',
  }

  const CASES: [keyof typeof SIGNATURES, VulnerabilityReport | 'failed', number][] = [
    // A deployment that never set KONFIG_ADVISORIES_ENABLED. The switch decides,
    // not the data - the fleet in hand has plenty of posture to show.
    ['disabled', report({ enabled: false, error: 'advisory lookup is not configured' }), 200],
    // The request itself failed, so the console does not know whether the
    // feature is even on. It must not answer "page not found" to that, and it
    // must not answer "nothing known" either.
    ['unasked', 'failed', 1000],
    ['not scanned', report({ inventoried_hosts: 0 }), 1000],
    ['lookup failed', report({ error: 'osv.dev returned 503 Service Unavailable' }), 1000],
    ['clean', report({}), 1000],
    [
      'vulnerable',
      report({
        vulnerabilities: [
          {
            id: 'CVE-2026-1234',
            severity: 'CRITICAL',
            ecosystem: 'Debian:12',
            package: 'curl',
            version: '7.88.1-10+deb12u5',
            agents: ['web-01'],
          },
        ],
      }),
      1000,
    ],
  ]

  it.each(CASES)('reads %s as itself and as nothing else', async (name, advisory, minimum) => {
    const { body } = await render(FLEET, minimum, advisory)

    expect(body).toContain(SIGNATURES[name])
    for (const [other, signature] of Object.entries(SIGNATURES)) {
      if (other !== name) expect(body).not.toContain(signature)
    }
  })

  // The half of the "could not ask" reading that is not about the advisory panel
  // at all: the fleet's posture comes from facts the hosts report and does not
  // depend on the advisory read, so a failed advisory request must not take the
  // page down with it. It used to - the page gated on `enabled`, which a failed
  // read resolves to false, so the whole thing rendered as "page not found".
  it('keeps the fleet’s own posture when the advisory read fails', async () => {
    const { body } = await render(FLEET, 1000, 'failed')

    expect(body).toContain('patch posture')
    expect(body).toContain('web-01')
    expect(body).toContain('security updates')
    expect(body).not.toContain('page not found')
  })

  // ...and the coverage numbers that qualify an advisory answer are not rendered
  // from an answer nobody got. `0 of 0 hosts inventoried` beside a failed request
  // is the same class of claim as a band of zeroes on an unread fleet.
  it('claims no coverage for an advisory answer it never received', async () => {
    const { body } = await render(FLEET, 1000, 'failed')

    expect(body).not.toContain('hosts inventoried')
    expect(body).not.toContain('not covered below')
  })

  // The advisory read does not poll, so the error row would otherwise stand
  // until the stale window ran out and the page was revisited. The retry is
  // offered beside the panel's heading, and only there: the fleet read worked.
  it('offers a retry for the advisory read alone', async () => {
    const { markup } = await render(FLEET, 1000, 'failed')

    expect(markup.match(/<button[^>]*>(?:(?!<\/button>).)*retry<\/button>/gs)).toHaveLength(1)
    expect(markup).not.toContain('could not load the fleet')
  })
})
