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
  //
  // It used to render `NotFound`, whose copy is "the page you're looking for
  // doesn't exist or has moved" and "a link to a config object that has since
  // been removed from the git source lands here too". Both sentences are false
  // here, and both send the operator hunting for a mistyped URL or a deleted
  // object when the answer is one environment variable - which the report was
  // already carrying, in the `error` field the gate threw away.
  it('says what to switch on rather than that the page does not exist', async () => {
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

    expect(body).toContain('advisory lookup is not enabled')
    expect(body).toContain('KONFIG_ADVISORIES_ENABLED')
    // The controlplane's own reason, relayed rather than discarded.
    expect(body).toContain('advisory lookup is not configured')
    expect(body).not.toContain('page not found')
    expect(body).not.toContain("doesn't exist or has moved")
    // Still not the page: no fleet, no counts, no advisory panel.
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

  // Going and reading the advisory is the most likely next action on a security
  // surface, and it was a copy-paste into a search engine: the id, the CVE and
  // even `source` - a URL - were all inert text.
  it('links the advisory, the CVE and the source through to where they live', async () => {
    const markup = await render(fleet, withAdvisories)

    expect(markup).toContain('href="https://osv.dev/vulnerability/DSA-5610-1"')
    expect(markup).toContain('href="https://nvd.nist.gov/vuln/detail/CVE-2024-2398"')
    expect(markup).toContain('href="https://api.osv.dev"')
    // Leaving the console is stated rather than left to the icon alone.
    expect(markup).toContain('rel="noreferrer"')
    expect(markup).toContain('opens in a new tab')
  })

  // The ecosystem is what makes a package name mean anything: the API type's own
  // doc comment says so ("a package name means different code in two
  // distributions"), and the row dropped it, so two rows reading `curl` gave no
  // sign they were different distributions.
  it('says which ecosystem a package name was matched in', async () => {
    const body = text(await render(fleet, withAdvisories))

    expect(body).toContain('Debian:12')
  })

  // The table rendered the controlplane's order, which sorts by affected-host
  // count - so a CRITICAL on one host sat below a LOW on nine, on the page whose
  // first question is what is worst.
  it('leads with the worst advisory, not the widest one', async () => {
    const markup = await render(fleet, {
      enabled: true,
      source: 'https://api.osv.dev',
      inventoried_hosts: 4,
      total_hosts: 4,
      vulnerabilities: [
        {
          id: 'DSA-LOW-1',
          severity: 'LOW',
          ecosystem: 'Debian:12',
          package: 'zlib',
          version: '1:1.2.13',
          agents: ['web-01', 'db-01', 'db-02'],
        },
        {
          id: 'DSA-CRIT-1',
          severity: 'CRITICAL',
          ecosystem: 'Debian:12',
          package: 'curl',
          version: '7.88.1',
          agents: ['web-01'],
        },
      ],
    } as VulnerabilityReport)

    expect(markup.indexOf('DSA-CRIT-1')).toBeLessThan(markup.indexOf('DSA-LOW-1'))
  })

  // An advisory the source database published no rating for used to render as a
  // bare em dash: silent to a screen reader, and easily read as "none" on a page
  // where the neighbouring cells are severities.
  it('says an advisory is unrated rather than showing a bare dash', async () => {
    const body = text(
      await render(fleet, {
        enabled: true,
        source: 'https://api.osv.dev',
        inventoried_hosts: 4,
        total_hosts: 4,
        vulnerabilities: [
          {
            id: 'GHSA-xxxx',
            ecosystem: '',
            package: 'left-pad',
            version: '1.0.0',
            agents: ['web-01'],
          },
        ],
      } as VulnerabilityReport),
    )

    expect(body).toContain('unrated')
    expect(body).toContain('no severity rating from the source database')
    // An ecosystem konfig could not map is stated too, rather than left blank.
    expect(body).toContain('unmapped')
  })
})
