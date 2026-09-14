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

import type { Agent, Vulnerability, VulnerabilityReport } from '@/lib/api/types'
import { View } from './views/View'
import { agentKeys } from '@/features/agents/queries'
import { patchKeys } from './queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The console's tests are pure-logic everywhere else, and for arithmetic that is
// the right level. This page earned one more: three of its states differ only in
// what they *refuse to imply* - lookup off, nothing inventoried, and a genuinely
// clean fleet all show no advisories - so the thing worth pinning is the words on
// the page, and no amount of testing `totals()` reaches them.
//
// It renders to a string rather than to a DOM, which needs nothing the client
// does not already depend on: no jsdom, no testing-library. What it catches is a
// render that throws (the router's error boundary swallows those, so a broken
// page is a blank one rather than a stack trace) and copy that quietly says the
// wrong thing.

const fleet = [
  {
    id: 'web-01',
    name: 'web-01',
    status: 'online',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-08-25T12:00:00Z',
    facts: {
      role: 'web',
      distro: 'debian',
      pending_updates: '23',
      security_updates: '4',
      reboot_required: 'true',
    },
  },
  {
    id: 'db-01',
    name: 'db-01',
    status: 'online',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-08-25T12:00:00Z',
    facts: {
      role: 'db',
      distro: 'rocky',
      pending_updates: '6',
      security_updates: '0',
      reboot_required: 'false',
    },
  },
  {
    id: 'db-02',
    name: 'db-02',
    status: 'online',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-08-25T12:00:00Z',
    facts: {
      role: 'db',
      distro: 'rocky',
      pending_updates: '0',
      security_updates: '0',
      reboot_required: 'false',
    },
  },
  // The host that reported nothing, which is the whole reason this page is
  // careful: it must never be counted with the ones that reported clean.
  {
    id: 'legacy-01',
    name: 'legacy-01',
    status: 'offline',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-08-25T09:00:00Z',
    facts: { role: 'legacy', distro: 'alpine' },
  },
] as Agent[]

const withAdvisories = {
  enabled: true,
  source: 'https://api.osv.dev',
  inventoried_hosts: 1,
  total_hosts: 4,
  oldest_collected: '2026-08-25T11:00:00Z',
  vulnerabilities: [
    {
      id: 'DSA-5610-1',
      aliases: ['CVE-2024-2398'],
      severity: 'CRITICAL',
      summary: 'curl: heap buffer overflow in the SOCKS5 proxy handshake',
      ecosystem: 'Debian:12',
      package: 'curl',
      version: '7.88.1-10+deb12u5',
      agents: ['web-01'],
    },
  ],
} as VulnerabilityReport

// render mounts the page with its queries pre-seeded and returns the markup.
//
// The router and the tooltip provider are the app shell's, not decoration: the
// page's rows are router links and its dates are tooltips, and leaving either out
// throws inside a boundary that renders nothing - which is a test that passes
// against a blank page.
//
// TanStack renders nothing until the route tree has resolved, so this has to be
// awaited: without it every assertion below runs against an empty string.
//
// A router error boundary turns a thrown render into an empty string, so an
// assertion on content would pass vacuously against nothing at all.
async function render(
  agents: Agent[],
  report: VulnerabilityReport,
  // The floor that catches a render thrown into the router's error boundary.
  // Lowered for the one case whose correct output *is* a short page.
  minimum = 1000,
): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, agents)
  client.setQueryData(patchKeys.vulnerabilities(undefined), report)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: View }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/automation' }),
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

  expect(markup.length).toBeGreaterThan(minimum)
  return markup
}

// text strips the markup so an assertion reads what a person would, rather than
// matching a class name that says nothing about what the page communicates.
function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('the patch page', () => {
  // Worst first: a host with security updates is above one that only needs a
  // reboot, which is above one nobody can vouch for, which is above a clean
  // one.
  it('leads with the hosts that need acting on', async () => {
    const markup = await render(fleet, withAdvisories)

    const order = ['web-01', 'db-01', 'legacy-01', 'db-02'].map((host) => markup.indexOf(host))
    expect(order).toEqual([...order].sort((left, right) => left - right))
  })

  // The tile is its own number, not folded into a clean count.
  //
  // And the row shows an em dash where a count would be, so nothing on the page
  // vouches for a host that never answered.
  it('never reports an unknown host as a zero', async () => {
    const body = text(await render(fleet, withAdvisories))

    expect(body).toContain('not reported')
    expect(body).toContain('—')
  })

  // A deployment that never set KONFIG_ADVISORIES_ENABLED has no patch page,
  // and the fleet in hand has plenty of posture to show - which is the point:
  // the switch decides, not the data. What must never happen is the page
  // rendering its counts with the advisory panel quietly missing, because a
  // half-page is the one outcome that reads as a broken console.
  it('does not exist at all when the feature is off', async () => {
    const body = text(
      await render(
        fleet,
        {
          enabled: false,
          error: 'advisory lookup is not configured',
          inventoried_hosts: 0,
          total_hosts: 4,
          vulnerabilities: [],
        } as VulnerabilityReport,
        200,
      ),
    )

    expect(body).toContain('page not found')
    expect(body).not.toContain('patch posture')
    expect(body).not.toContain('web-01')
    expect(body).not.toContain('known advisories')
  })

  // The gap is stated, not left to be worked out from two numbers.
  //
  // And a relayed verdict names where it came from.
  it('says how much of the fleet an advisory answer actually covers', async () => {
    const body = text(await render(fleet, withAdvisories))

    // Real plurals, not "host(s)": the count is already in hand, so hedging it
    // is a hedge the page never needed to make.
    expect(body).toContain('1 of 4 hosts inventoried')
    expect(body).toContain('3 hosts have no inventory')
    expect(body).toContain('api.osv.dev')
  })

  // "nothing known against the packages the reporting hosts hold" is a much
  // narrower claim than "you are fine", and the difference is the whole panel.
  it('says nothing is known rather than nothing is wrong', async () => {
    const body = text(
      await render(fleet, {
        enabled: true,
        source: 'https://api.osv.dev',
        inventoried_hosts: 4,
        total_hosts: 4,
        vulnerabilities: [],
      } as VulnerabilityReport),
    )

    expect(body).toContain('nothing known against the packages')
    expect(body).toContain('is not a scanner')
  })

  // No dangling "0 waiting in total" captions under empty tiles.
  it('tells a fleet with no agents how the page fills in', async () => {
    const body = text(
      await render([], {
        enabled: true,
        source: 'https://api.osv.dev',
        inventoried_hosts: 0,
        total_hosts: 0,
        vulnerabilities: [],
      } as VulnerabilityReport),
    )

    expect(body).toContain('no agents are registered')
    expect(body).not.toContain('waiting in total')
  })

  // A CVE number is what an operator has in hand; the DSA is what the database
  // calls it, and showing only the latter loses the search.
  //
  // The affected host is a link to act on, not a count to go and resolve, so
  // this one asserts against the markup: an href does not survive text().
  it('names the CVE beside the advisory id', async () => {
    const markup = await render(fleet, withAdvisories)
    const body = text(markup)

    expect(body).toContain('DSA-5610-1')
    expect(body).toContain('CVE-2024-2398')
    expect(markup).toContain('href="/agents/web-01"')
  })
})

// The advisory table, read as the security report it is: the order it leads
// with, the severity word it puts on a row, and the one link on the page that
// leaves the console.
describe('the advisory table', () => {
  const advisory = (fields: Partial<Vulnerability>): Vulnerability =>
    ({
      id: 'DSA-0000-0',
      ecosystem: 'Debian:12',
      package: 'curl',
      version: '7.88.1-10+deb12u5',
      agents: ['web-01'],
      ...fields,
    }) as Vulnerability

  const report = (vulnerabilities: Vulnerability[], fields: Partial<VulnerabilityReport> = {}) =>
    ({
      enabled: true,
      source: 'https://api.osv.dev',
      inventoried_hosts: 4,
      total_hosts: 4,
      vulnerabilities,
      ...fields,
    }) as VulnerabilityReport

  // The controlplane sorts by how many hosts an advisory affects, so a critical
  // on one host arrives below a low on twelve. On a page whose whole thesis is
  // "worst first" that is the wrong lead, and it is invisible unless pinned:
  // both rows render either way.
  it('leads with the worst severity rather than the widest blast radius', async () => {
    const markup = await render(
      fleet,
      report([
        advisory({ id: 'DSA-1111-1', severity: 'LOW', agents: ['web-01', 'db-01', 'db-02'] }),
        advisory({ id: 'DSA-2222-2', severity: 'CRITICAL', agents: ['web-01'] }),
      ]),
    )

    expect(markup.indexOf('DSA-2222-2')).toBeLessThan(markup.indexOf('DSA-1111-1'))
  })

  // Severity carries a word, never only a colour (§2) - and the word is the
  // console's own, because index.css lowercases badges and every database spells
  // the middle of the scale differently. What the database actually said stays
  // reachable rather than being dropped on the floor.
  it('reports a severity in the console’s own words and keeps the database’s', async () => {
    const body = text(await render(fleet, report([advisory({ severity: 'MODERATE' })])))

    expect(body).toContain('medium')
    expect(body).toContain('MODERATE')
  })

  // The controlplane falls back to a CVSS score when a database has no word
  // (`pickSeverity`), and a 9.8 used to render in the same neutral badge as a
  // typo - sorted to the bottom of the table, styled as "nobody mapped this".
  it('reads a cvss score the controlplane fell back to as a severity', async () => {
    const body = text(await render(fleet, report([advisory({ severity: 'CVSS_V3 9.8' })])))

    expect(body).toContain('critical')
  })

  // A severity nobody mapped keeps the database's own casing and is neutral
  // rather than reassuring: it is data, not our copy, and `data-verbatim` is what
  // stops index.css lowercasing it.
  it('shows a severity it could not place exactly as it was given', async () => {
    const markup = await render(fleet, report([advisory({ severity: 'Spicy' })]))

    // On the badge itself, not merely somewhere on the page: index.css lowercases
    // `[data-slot='badge']`, so the attribute has to be on the element carrying
    // the word or "Spicy" still renders as "spicy".
    expect(markup).toMatch(/<span[^>]*data-verbatim[^>]*>Spicy<\/span>/)
    expect(text(markup)).toContain('Spicy')
  })

  // The advisory id links out to the database that issued it. target="_blank"
  // because the console is the tab the operator is working in, and the rel is
  // what stops the database being handed the opener.
  it('opens the advisory on osv.dev safely, named by its id', async () => {
    const markup = await render(fleet, report([advisory({ id: 'DSA-5610-1' })]))

    expect(markup).toContain('href="https://osv.dev/vulnerability/DSA-5610-1"')
    expect(markup).toContain('target="_blank"')
    expect(markup).toContain('rel="noreferrer noopener"')
    // The accessible name includes the id: a column of links all reading
    // "external link" tells a screen-reader user how many they have, not which.
    expect(text(markup)).toContain('(opens DSA-5610-1 on osv.dev in a new tab)')
  })

  // The id is scanner-supplied, and an href is one of the few places a string
  // becomes executable. Anything not shaped like a database id is not made into
  // a link at all, so there is no url to smuggle anything into - and the id is
  // still shown, because a row an operator cannot act on is worse than an ugly
  // one.
  it('refuses to build a link out of an id that is not one', async () => {
    const markup = await render(
      fleet,
      report([advisory({ id: 'javascript:alert(document.cookie)' })]),
    )

    expect(markup).not.toContain('href="javascript')
    expect(markup).not.toContain('osv.dev/vulnerability/javascript')
    expect(text(markup)).toContain('javascript:alert(document.cookie)')
  })

  // KONFIG_ADVISORIES_ENDPOINT can point at an OSV-compatible mirror inside a
  // private network, whose ids osv.dev has never heard of. A link that 404s is
  // worse than the text it replaced.
  it('does not link to osv.dev for a deployment reading from a mirror', async () => {
    const markup = await render(
      fleet,
      report([advisory({ id: 'DSA-5610-1' })], { source: 'https://osv.mirror.internal' }),
    )

    expect(markup).not.toContain('osv.dev/vulnerability')
    expect(text(markup)).toContain('DSA-5610-1')
  })

  // A lookup that failed part-way still matched something, and those rows are the
  // useful half. The note used to take over the table body, so a partial answer
  // showed the error and hid every advisory it had managed to find.
  it('keeps the advisories it did find when the lookup did not complete', async () => {
    const body = text(
      await render(
        fleet,
        report([advisory({ id: 'DSA-5610-1', severity: 'HIGH' })], {
          error: 'osv.dev returned 503 Service Unavailable',
        }),
      ),
    )

    expect(body).toContain('lookup incomplete')
    expect(body).toContain('503 Service Unavailable')
    expect(body).toContain('DSA-5610-1')
    // ...and it does not also claim there is nothing known, which is the reading
    // this panel exists to keep apart from a failed answer.
    expect(body).not.toContain('nothing known against the packages')
  })
})
