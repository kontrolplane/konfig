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
import { writePage, type PageCase } from './harness'
import type {
  Account,
  Agent,
  GitSource,
  Invitation,
  Member,
  OrchestrationRun,
  Schedule,
  User,
  VulnerabilityReport,
} from '@/lib/api/types'
import { AuthContext } from '@/lib/auth-session'
import { userKeys } from '@/features/account/queries'
import { organisationKeys } from '@/features/access/queries'
import { invitationKeys } from '@/features/access/invitations'
import { agentKeys } from '@/features/agents/queries'
import { fileKeys } from '@/features/files/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { patchKeys } from '@/features/patch/queries'
import { versionKeys } from '@/features/settings/queries'
import type { BuildInfo } from '@/features/settings/version'
import { View as AccessUsers } from '@/features/access/views/users/View'
import { AgentTokenSection } from '@/features/access/components/AgentTokenSection'
import { InvitationsSection } from '@/features/access/components/InvitationsSection'
import { MembersSection } from '@/features/access/components/MembersSection'
import { View as Invite } from '@/features/access/invite/View'
import { View as Dashboard } from '@/features/dashboard/views/View'
import { View as AccountView } from '@/features/account/views/View'
import { View as Settings } from '@/features/settings/views/View'
import { BuildVersions } from '@/features/settings/components/BuildVersions'

// §8, the second pass: the same pages, seeded with TYPICAL content instead of
// adversarial content, to answer the opposite question. access.audit,
// dashboard.audit and account-settings.audit all seed the longest string the
// wire can produce, which is right for "is anything cut off" and actively
// misleading for "does anything wrap that shouldn't" - every column in those
// renders is wrapping, so a column that wraps a six-character role looks the
// same as one that does not.
//
// So: ordinary people, ordinary hosts, `admin`/`member`, `web-01`, `1.24.0`,
// with exactly one long row per table for contrast. Judged at `width:
// undefined` and at 1024 only (§8 - 560 is desktop layout squeezed thin and
// wrapping there is the fallback working, not a defect).
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// Desktop, and the width the real shell gives a page at a 1024px viewport
// (viewport minus the 16rem sidebar). Never 560 here.
const WIDTHS: Array<[string, number | undefined]> = [
  ['desktop', undefined],
  ['lg', 768],
]

// ---------------------------------------------------------------------------
// access / users
// ---------------------------------------------------------------------------

// Real-but-ordinary people. First and last name, one address each, nothing
// double-barrelled except the last row, which is the single long contrast row.
const PEOPLE: Array<[string, string, string, Member['role']]> = [
  ['Ada', 'Lovelace', 'ada@kontrolplane.example', 'owner'],
  ['Grace', 'Hopper', 'grace@kontrolplane.example', 'owner'],
  ['Alan', 'Turing', 'alan@kontrolplane.example', 'admin'],
  ['Levi', 'van Noort', 'levi@kontrolplane.example', 'owner'],
  ['Katherine', 'Johnson', 'katherine@kontrolplane.example', 'member'],
  ['Jean Bartik', 'Antonelli', 'jean.bartik@kontrolplane.example', 'member'],
  // One long row, for contrast only. Everything above it is what the page
  // normally holds.
  [
    'Jean-Baptiste',
    'Grenouille de la Fontaine',
    'platform-engineering-oncall@kontrolplane.example',
    'member',
  ],
]

const ME = 'u-4' // Levi van Noort, the signed-in owner ('you', no controls)

const members: Member[] = PEOPLE.map(([first, last, email, role], i) => ({
  user_id: `u-${i + 1}`,
  email,
  first_name: first,
  last_name: last,
  role,
  avatar: '',
}))

const me: User = {
  id: ME,
  organisation_id: 'org-1',
  email: 'levi@kontrolplane.example',
  role: 'owner',
  first_name: 'Levi',
  last_name: 'van Noort',
  avatar: '',
}

// An ordinary organisation name: two words, not a 60-character holding company.
const ORG = 'Kontrolplane'

const FUTURE = '2026-09-21T08:14:22Z'
const PAST = '2026-09-01T08:14:22Z'

const invitation = (over: Partial<Invitation>): Invitation =>
  ({
    id: `inv-${Math.random().toString(36).slice(2, 10)}`,
    organisation_name: ORG,
    email: 'ada@kontrolplane.example',
    role: 'member',
    team_id: null,
    team_name: '',
    token: 'inv_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
    status: 'pending',
    created_at: '2026-09-14T08:14:22Z',
    expires_at: FUTURE,
    ...over,
  }) as Invitation

// Four ordinary invitations and one long one. `member` and `admin` on most
// rows: those are the words the role column really holds, and the whole point
// of this pass is whether they sit on one line.
const invitations: Invitation[] = [
  invitation({ email: 'ada@kontrolplane.example', role: 'member' }),
  invitation({ email: 'grace@kontrolplane.example', role: 'admin' }),
  invitation({ email: 'alan@kontrolplane.example', role: 'member', expires_at: PAST }),
  invitation({ email: 'katherine@kontrolplane.example', role: 'owner', status: 'accepted' }),
  invitation({
    email: 'platform-engineering-oncall@kontrolplane.example',
    role: 'member',
    team_name: 'observability',
  }),
]

const TOKEN = 'agt_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f97c1d0b4e6a3f85d2c9b07e41'

function UsersPage(): ReactElement {
  return <AccessUsers extra={<AgentTokenSection />} />
}

const users: Omit<PageCase, 'name' | 'width'> = {
  path: '/access/organisation',
  component: UsersPage,
  seed: (client) => {
    client.setQueryData(userKeys.current, me)
    client.setQueryData(organisationKeys.members, members)
    client.setQueryData(invitationKeys.all, invitations)
    client.setQueryData(organisationKeys.agentToken, TOKEN)
  },
}

// ---------------------------------------------------------------------------
// invite (public)
// ---------------------------------------------------------------------------

const TOK = 'inv_9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9'

const account: Account = {
  id: ME,
  organisation_id: 'org-0',
  email: 'levi@kontrolplane.example',
  role: 'owner',
  first_name: 'Levi',
  last_name: 'van Noort',
  avatar: '',
  avatar_color: '',
}

// Its own router, for the reason access.audit gives: the page reads
// `useParams({ from: '/invite/$token' })`, which only resolves under a route of
// that id.
function invitePage(
  name: string,
  width: number | undefined,
  signedIn: boolean,
  seed: (client: QueryClient) => void | Promise<void>,
): PageCase {
  const rootRoute = createRootRoute()
  const inner = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/invite/$token', component: Invite }),
      createRoute({ getParentRoute: () => rootRoute, path: '/login' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/invite/${TOK}`] }),
  })

  return {
    name,
    width,
    path: '/',
    seed: async (client) => {
      await seed(client)
      await inner.load()
    },
    component: () => (
      <AuthContext.Provider
        value={{
          account: signedIn ? account : null,
          isAuthenticated: signedIn,
          logout: () => Promise.resolve(),
          refresh: () => {},
        }}
      >
        <RouterProvider router={inner} />
      </AuthContext.Provider>
    ),
  }
}

const preview = (over: Partial<Invitation>) => (client: QueryClient) =>
  client.setQueryData(
    invitationKeys.preview(TOK),
    invitation({ email: 'ada@kontrolplane.example', ...over }),
  )

// ---------------------------------------------------------------------------
// dashboard
// ---------------------------------------------------------------------------

// §8's hostnames: what an operator actually has, plus one long one.
const HOSTS = [
  'web-01',
  'db-02.eu-west-1',
  'cache-03',
  'web-02',
  'bastion',
  'web-edge-07.eu-central-1.prod.internal',
]

const SYSTEMS = ['Debian GNU/Linux 12 (bookworm)', 'Ubuntu 24.04.1 LTS']

const agent = (index: number): Agent =>
  ({
    id: `a-${index}`,
    name: HOSTS[index % HOSTS.length],
    status: index % 5 === 0 ? 'offline' : 'online',
    last_seen: '2026-09-14T08:14:22Z',
    facts: {
      os: SYSTEMS[index % SYSTEMS.length],
      arch: 'x86_64',
      pending_updates: '4',
      security_updates: index % 3 === 0 ? '2' : '0',
    },
    converged_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  }) as Agent

const AGENTS: Agent[] = Array.from({ length: 6 }, (_, index) => agent(index))

const STATE_TASKS = AGENTS.filter((_, index) => index % 3 === 0).map((host) => ({
  agent_id: host.id,
  status: 'failed',
}))

const SOURCE = {
  id: 'gs-1',
  repo: 'kontrolplane/konfig',
  branch: 'main',
  last_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
} as GitSource

const VULNERABILITIES = {
  enabled: true,
  vulnerabilities: [],
  inventoried_hosts: 6,
  total_hosts: 6,
} as VulnerabilityReport

// Short run names, which is what these are when they are not a path through
// the config repo. One long one at the bottom for contrast.
const RUNS = [
  'nightly-patch',
  'web-tier',
  'base',
  'observability',
  'platform/observability/node-exporter-upgrade',
].map(
  (name, index) =>
    ({
      id: `r-${index}`,
      name,
      status: index % 3 === 0 ? 'failed' : index % 3 === 1 ? 'running' : 'succeeded',
      created_at: '2026-09-14T07:00:00Z',
    }) as OrchestrationRun,
)

const SCHEDULES = [
  ['nightly-patch', '0 3 * * 0'],
  ['fact-refresh', '*/5 * * * *'],
  ['drift-sweep', '15 2 * * 1-5'],
  ['cert-audit', '0 6 1 * *'],
  ['weekly-security-patch-window-eu-central-1', '30 23 * * *'],
].map(
  ([name, cron], index) =>
    ({
      id: `s-${index}`,
      name,
      cron,
      kind: 'orchestration',
      last_run_at: '2026-09-14T03:00:00Z',
    }) as Schedule,
)

const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/patch',
  '/orchestration-runs',
  '/orchestration-runs/$runId',
  '/automation/schedules',
  '/events',
] as const

const seedDashboard = (client: QueryClient) => {
  client.setQueryData(agentKeys.all, AGENTS)
  client.setQueryData(agentKeys.latestState(), STATE_TASKS)
  client.setQueryData(fileKeys.gitSource, SOURCE)
  client.setQueryData(orchestrationKeys.runs, RUNS)
  client.setQueryData(scheduleKeys.all, SCHEDULES)
  client.setQueryData(patchKeys.vulnerabilities(), VULNERABILITIES)
}

// qlmanage writes a 1300x1300 square of the *top* of the document, and this
// page is several of those tall - so the automation panels have to be scrolled
// up into the crop. Same device as dashboard.audit.
const slice = (component: () => ReactElement | null, offset: number) =>
  function Slice() {
    return <div style={{ marginTop: -offset }}>{component()}</div>
  }

// ---------------------------------------------------------------------------
// account / settings
// ---------------------------------------------------------------------------

// An ordinary address and an ordinary name: `ada@kontrolplane.example` is the
// string §8 names, and it must be one line.
const SESSION = {
  account: {
    id: 'u-1',
    organisation_id: '3f1d8c02-9b47-4a6e-8d12-0c7a5e9b4f38',
    email: 'ada@kontrolplane.example',
    role: 'owner',
    first_name: 'Ada',
    last_name: 'Lovelace',
    avatar_color: '#000000',
  } as Account,
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

const AVATAR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

const user: User = {
  id: 'u-1',
  organisation_id: SESSION.account.organisation_id,
  email: 'ada@kontrolplane.example',
  role: 'owner',
  first_name: 'Ada',
  last_name: 'Lovelace',
  avatar: AVATAR,
  avatar_color: '#000000',
  provider: 'github',
  created_at: '2024-03-11T09:14:02Z',
} as User

const accountPage = (name: string, width: number | undefined): PageCase => ({
  name,
  width,
  path: '/account',
  component: () => (
    <AuthContext.Provider value={SESSION}>
      <AccountView />
    </AuthContext.Provider>
  ),
  seed: (client) => {
    client.setQueryData(userKeys.current, user)
  },
})

// A normal stamped build on both halves: `v1.24.0` and an 8-character short
// sha, which is what `git describe`/`git rev-parse --short` produce and what
// §8 names. The `build` prop exists because vite's define hands every test run
// an unstamped console build, so through the page itself every reading
// collapses to "unstamped, nothing to compare".
const consoleSide: BuildInfo = {
  version: 'v1.24.0',
  commit: '9f2c4a7e',
  date: '2026-09-13T17:42:09Z',
}

const controlplaneSide: BuildInfo = {
  version: 'v1.24.0',
  commit: '1b83d560',
  date: '2026-09-13T11:05:44Z',
  go: 'go1.24.0',
  platform: 'linux/amd64',
}

const buildPage = (name: string, width: number | undefined): PageCase => ({
  name,
  width,
  path: '/settings',
  component: () => (
    <div className="space-y-6">
      <BuildVersions build={consoleSide} />
    </div>
  ),
  seed: (client) => {
    client.setQueryData(versionKeys.controlplane, controlplaneSide)
  },
})

const settingsPage = (name: string, width: number | undefined): PageCase => ({
  name,
  width,
  path: '/settings',
  component: Settings,
  seed: (client) => {
    client.setQueryData(versionKeys.controlplane, controlplaneSide)
  },
})

// ---------------------------------------------------------------------------

function pages(name: string, page: Omit<PageCase, 'name' | 'width'>) {
  describe(name, () => {
    it.each(WIDTHS)(`writes ${name}-%s`, async (suffix, width) => {
      await writePage({ ...page, name: `${name}-${suffix as string}`, width }, OUT)
    })
  })
}

pages('t-users', users)
pages('t-members', { ...users, component: MembersSection })

// The members table as somebody who is not a manager sees it. This is not a
// permissions case, it is a *width* case: `editable` is false on every row, so
// no row renders the `h-8 w-28` select and the role column's only content is a
// RoleBadge - whose min-content is ~1 character, because `shape="block"`
// brings `wrap-anywhere`. With RowFill on the member column holding every
// other column at min-content, that is the column collapsing. The manager
// reading above cannot show it: one select is a definite width and floors the
// column for all of them.
pages('t-members-plain', {
  ...users,
  component: MembersSection,
  seed: (client) => {
    client.setQueryData(userKeys.current, { ...me, role: 'member' })
    client.setQueryData(organisationKeys.members, members)
    client.setQueryData(invitationKeys.all, invitations)
  },
})
pages('t-invitations', { ...users, component: InvitationsSection })

// One 560 render of the invitations table, and it is not a wrapping judgement
// (§8 says not to chase 560). It is the overflow check the actions column's
// `lg:w-56` needs: at a harness `width` the `lg:` branch is still on, so 560
// is the narrowest container that reading is ever squeezed into here, and the
// question is only whether the revoke button stays inside Card's
// overflow-hidden.
describe('t-invitations-560', () => {
  it('writes t-invitations-560', async () => {
    await writePage(
      { ...users, component: InvitationsSection, name: 't-invitations-560', width: 560 },
      OUT,
    )
  })
})

describe('t-invite', () => {
  it.each(WIDTHS)('writes t-invite-%s', async (suffix, width) => {
    await writePage(invitePage(`t-invite-${suffix as string}`, width, false, preview({})), OUT)
  })
  it.each(WIDTHS)('writes t-invite-expired-%s', async (suffix, width) => {
    await writePage(
      invitePage(
        `t-invite-expired-${suffix as string}`,
        width,
        false,
        preview({ status: 'revoked' }),
      ),
      OUT,
    )
  })
  // Signed in as somebody the invitation was not sent to, which is the only
  // reading on this page that puts two addresses in one sentence inside the
  // `max-w-sm` measure. Two ordinary ones, so the question is whether they sit
  // on one line each inside the prose.
  it.each(WIDTHS)('writes t-invite-elsewhere-%s', async (suffix, width) => {
    await writePage(
      invitePage(`t-invite-elsewhere-${suffix as string}`, width, true, preview({})),
      OUT,
    )
  })
})

describe('t-dashboard', () => {
  it.each(
    ([0, 1150, 2300] as const).flatMap((offset) =>
      WIDTHS.map(([suffix, width]) => [`t-dashboard-${suffix}-${offset}`, width, offset] as const),
    ),
  )('writes %s', async (name, width, offset) => {
    await writePage(
      {
        name,
        width,
        path: '/',
        component: slice(Dashboard, offset),
        destinations: DESTINATIONS,
        seed: seedDashboard,
      },
      OUT,
    )
  })
})

describe('t-account-settings', () => {
  it.each(WIDTHS)('writes t-account-%s', async (suffix, width) => {
    await writePage(accountPage(`t-account-${suffix as string}`, width), OUT)
  })
  it.each(WIDTHS)('writes t-settings-%s', async (suffix, width) => {
    await writePage(settingsPage(`t-settings-${suffix as string}`, width), OUT)
  })
  it.each(WIDTHS)('writes t-build-%s', async (suffix, width) => {
    await writePage(buildPage(`t-build-${suffix as string}`, width), OUT)
  })
})
