import type { ReactElement } from 'react'
import { describe, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { PackageIcon } from 'lucide-react'

import { writePage, LONG, type PageCase } from './harness'
import type { Agent, InstalledPackage } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { patchKeys } from '@/features/patch/queries'
import { ListBody, ListCard } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { View as Packages } from '@/features/agents/views/$agentId/packages/View'
import { View as Settings } from '@/features/agents/views/$agentId/settings/View'

// Writes the agent packages and settings tabs to .html for a WebKit render. Not
// an assertion test: the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// A real agent id, because the packages tab prints it into the `konfig run
// --agent … query packages` line in its own description, and that sentence is
// the widest single token on the tab after the table.
const AGENT_ID = '9f2c4a7e-1b83-4d56-a041-9c8e73b0d415'

// Both tabs read the param through `useParams({ from: '/app/agents/$agentId' })`,
// which is a strict lookup by route id - so a match with exactly that id has to
// exist. The harness derives its memory-history entry from `path`, and a raw `$`
// in a URL matches nothing in TanStack (probed: zero matches, an empty render,
// which the harness reports as "the page threw"), so `path` cannot be both the
// param route and the URL.
//
// So the harness renders a one-line shell whose component is the real nested
// tree - pathless `app` layout route, `/agents/$agentId` under it, the tab under
// that - exactly as the tabs' own feature tests build it. The inner RouterProvider
// supplies the router context, while the QueryClientProvider and TooltipProvider
// the harness wraps everything in still apply.
function nested(
  component: () => ReactElement | null,
  destinations: readonly string[] = [],
): ReturnType<typeof createRouter> {
  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const tabRoute = createRoute({ getParentRoute: () => detailRoute, path: 'tab', component })
  return createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([detailRoute.addChildren([tabRoute])]),
      // An unresolved `to` throws into the router boundary and renders '',
      // which looks like a page with nothing wrong with it.
      ...destinations.map((p) => createRoute({ getParentRoute: () => rootRoute, path: p })),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/tab`] }),
  })
}

// The feature is behind KONFIG_ADVISORIES_ENABLED and the console learns it from
// the advisory report; without this the packages tab answers NotFound.
function patchOn(client: QueryClient) {
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: true,
    inventoried_hosts: 1,
    total_hosts: 1,
    vulnerabilities: [],
  })
}

const pkg = (name: string, version: string, ecosystem: string): InstalledPackage => ({
  package: name,
  version,
  ecosystem,
})

// Deliberately adversarial-but-real. Every name and version below is a shape a
// Debian/Ubuntu/RPM host actually reports: epochs, `~bpo` and `~22.04`
// backport suffixes, `+dfsg`, `+git<date>.<sha>` snapshots, dbgsym kernel
// images. The versions are the reason this page is the riskiest table in the
// console - they are opaque tokens with almost no break opportunity in them.
const packages: InstalledPackage[] = [
  pkg('linux-image-6.1.0-18-cloud-amd64', '1:6.1.76-1~bpo11+1', 'Debian:12'),
  pkg('linux-image-unsigned-6.5.0-35-generic-dbgsym', '6.5.0-35.35~22.04.1', 'Ubuntu:22.04'),
  pkg('ffmpeg', '2:8.4.0+dfsg-2ubuntu1~22.04.1', 'Ubuntu:22.04'),
  pkg('libreoffice-core', '4:7.4.7-1+deb12u1', 'Debian:12'),
  pkg('openjdk-17-jre-headless', '17.0.11+9-1~deb12u1', 'Debian:12'),
  pkg('grafana-agent-flow', '1:2.0.0+git20240521.1a2b3c4d-0ubuntu1~22.04.2', 'Ubuntu:22.04'),
  pkg('containerd.io', '1.6.33-3.1.el9', 'Rocky Linux:9'),
  // The worst case the collector can actually produce: a Debian *native*
  // package has no revision, so its version carries no hyphen at all and UAX14
  // offers nothing to break on. Every version above breaks at a hyphen, which
  // would let a `whitespace-normal` with no `break-words` look like it worked.
  // (internal/agent/inventory.go only ever reads dpkg, rpm and apk, and rpm's
  // `%{EPOCH}:%{VERSION}-%{RELEASE}` always has one - so this is the ceiling,
  // not a sha or an image digest, which this page will never be handed.)
  pkg('konfig-agent', '1:0.0~git20240521.1a2b3c4d+dfsg', 'Alpine:v3.19'),
  pkg('python3-google-auth-oauthlib', '0.4.6-2', ''),
]

// Enough rows to put the pager under the table, which the eight above do not
// (PAGE_SIZE is 50, and Pagination draws nothing for a single page).
const many: InstalledPackage[] = Array.from({ length: 58 }, (_, i) =>
  i < packages.length
    ? packages[i]
    : pkg(`libreoffice-l10n-${i}`, `4:7.4.7-${i}+deb12u1`, 'Debian:12'),
)

const agent: Agent = {
  id: AGENT_ID,
  name: LONG.hostname,
  status: 'online',
  last_seen: '2026-09-14T08:14:22Z',
  organisation_id: '00000000-0000-0000-0000-000000000000',
}

// The no-matches row cannot be reached through the page in this harness: the
// filter is `useState('')` and nothing types into it without JavaScript. So the
// same primitive is rendered in the same table shell, in the one state the
// page's own filter only reaches at runtime. A stand-in for the row, not for
// the page.
function NoMatches() {
  return (
    <ListCard>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>package</TableHead>
            <TableHead>version</TableHead>
            <TableHead>ecosystem</TableHead>
          </TableRow>
        </TableHeader>
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered
          colSpan={3}
          subject="packages"
          label="packages"
          empty={{ icon: PackageIcon, title: 'no inventory collected', hint: null }}
        />
      </Table>
    </ListCard>
  )
}

// One case: the inner router, plus whatever the tab needs in the cache. The
// inner router is loaded from `seed`, which the harness awaits before it
// renders.
function tab(
  name: string,
  component: () => ReactElement | null,
  destinations: readonly string[],
  seed: (client: QueryClient) => unknown,
): Omit<PageCase, 'width'> {
  const router = nested(component, destinations)
  return {
    name,
    path: '/',
    component: () => <RouterProvider router={router} />,
    seed: async (client) => {
      await seed(client)
      await router.load()
    },
  }
}

const cases: Omit<PageCase, 'width'>[] = [
  tab('packages-loaded', Packages, ['/patch'], (client) => {
    patchOn(client)
    client.setQueryData(patchKeys.inventory(AGENT_ID), packages)
  }),
  tab('packages-paged', Packages, ['/patch'], (client) => {
    patchOn(client)
    client.setQueryData(patchKeys.inventory(AGENT_ID), many)
  }),
  tab('packages-empty', Packages, ['/patch'], (client) => {
    patchOn(client)
    client.setQueryData(patchKeys.inventory(AGENT_ID), [])
  }),
  tab('packages-failed', Packages, ['/patch'], async (client) => {
    patchOn(client)
    await client.prefetchQuery({
      queryKey: patchKeys.inventory(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  }),
  tab('packages-no-matches', NoMatches, [], () => {}),
  tab('settings', Settings, ['/agents'], (client) =>
    client.setQueryData(agentKeys.detail(AGENT_ID), agent),
  ),
]

describe('agent packages and settings layout', () => {
  it.each(cases.flatMap((c) => [[c, undefined] as const, [c, 560] as const]))(
    'writes $0.name at %s',
    async (page, width) => {
      const suffix = width ? 'narrow' : 'desktop'
      await writePage({ ...page, name: `${page.name}-${suffix}`, width }, OUT)
    },
  )
})
