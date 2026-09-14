import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { GitSource, PlanAgent, PlanReport, PlanResource } from '@/lib/api/types'
import { fileKeys } from '@/features/files/queries'
import { profileKeys } from '@/features/profiles/queries'
import { valueKeys } from '@/features/values/queries'
import { moduleKeys } from '@/features/modules/queries'
import { reactorKeys } from '@/features/reactors/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { AuthContext, type AuthState } from '@/lib/auth-session'
import { PlanResult } from '@/features/source/components/PlanResult'
import { DetailColumns, DetailSection } from '@/components/Detail'
import { Card } from '@/components/ui/card'
import { View } from '@/features/source/views/View'

// Writes the git source page (and the plan report) to .html for a WebKit
// render. Not an assertion test: the output is looked at. See harness.tsx.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The source page reads the signed-in role through `useAuth`, and every control
// worth auditing for layout (sync, disconnect, the connect form, "reconfigure")
// is manager-only. `useAuth` throws outside a provider, so one is supplied here.
//
// Not `AuthProvider`: it reads the account out of `document.cookie` in a
// `useState` initialiser, and defining a `document` on globalThis is what
// @tanstack/router-core sniffs to decide it is in a browser - it then reads
// `window` and the harness throws before it renders anything. The context is
// exported for auth.tsx's provider only; this is a render script, and an owner
// is the reading that renders the most controls.
const OWNER: AuthState = {
  account: {
    id: 'u-1',
    organisation_id: 'org-1',
    email: LONG.email,
    role: 'owner',
    first_name: 'Ada',
    last_name: 'Lovelace-Hinterberger',
    avatar: '',
    avatar_color: '',
  },
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

const Page = () => (
  <AuthContext.Provider value={OWNER}>
    <View />
  </AuthContext.Provider>
)

// Every string the controlplane really stores, at the length it really reaches.
// The repo url carries a credential in its userinfo, which is what the page
// renders redacted (`https://•••@…`) - a single unbroken token as text and a
// different unbroken token in the href.
const REPO =
  'https://x-access-token:ghp_0Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk@github.com/kontrolplane-platform/infrastructure-configuration-monorepo.git'
const BRANCH = 'feature/Fix-Traefik-Ratelimit-On-Edge-Tier-EU-Central-1'

// A konfig.hcl that will not parse, as git and the HCL parser actually report
// it: several lines, the middle one a path plus a line/column.
const HCL_ERROR = `remote: Enumerating objects: 4821, done.
fatal: konfig.hcl:142,17-38: Unsupported argument; An argument named "rate_limit_average_burst" is not expected here.
  on profiles/edge/traefik.konfig.hcl line 142, in profile "edge-tier-eu-central-1"`

const source = (over: Partial<GitSource> = {}): GitSource =>
  ({
    id: 'gs-1',
    repo: REPO,
    branch: BRANCH,
    webhook_secret: 'whsec-never-rendered',
    github_installation_id: 48219374,
    last_sha: LONG.sha,
    last_synced_at: '2026-09-14T08:14:22Z',
    last_error: '',
    created_at: '2026-08-01T10:00:00.000Z',
    updated_at: '2026-09-14T08:14:22Z',
    ...over,
  }) as GitSource

// The inventory's seven counts. Rows of a fixed shape, but the panel below them
// (the "did not answer" line plus a retry button) only appears with failures.
const rows = (client: { setQueryData: (key: readonly unknown[], data: unknown) => unknown }) => {
  client.setQueryData(profileKeys.all, new Array(14).fill({}))
  client.setQueryData(valueKeys.all, new Array(213).fill({}))
  client.setQueryData(moduleKeys.all, new Array(37).fill({}))
  client.setQueryData(fileKeys.all, new Array(1284).fill({}))
  client.setQueryData(reactorKeys.all, new Array(9).fill({}))
  client.setQueryData(orchestrationKeys.all, new Array(4).fill({}))
  client.setQueryData(scheduleKeys.all, new Array(6).fill({}))
}

const destinations = [
  '/profiles',
  '/values',
  '/modules',
  '/files',
  '/automation',
  '/automation/orchestrations',
  '/automation/schedules',
  '/agents',
  '/documentation',
] as const

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/source',
  component: Page,
  destinations,
  seed: (client) => {
    rows(client)
    client.setQueryData(fileKeys.gitSource, source())
  },
}

// A sync that failed on a konfig.hcl that will not parse, with three of the
// seven inventory reads also down: the destructive alert, the auth hint, and the
// inventory's own failure line all on one screen.
const failed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    rows(client)
    client.setQueryData(fileKeys.gitSource, source({ last_error: HCL_ERROR }))
    for (const key of [orchestrationKeys.all, scheduleKeys.all, reactorKeys.all]) {
      await client.prefetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    }
  },
}

// An auth failure instead, which is the branch that adds the "this looks like a
// private repository" line under the git message.
const authFailed: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    rows(client)
    client.setQueryData(
      fileKeys.gitSource,
      source({
        github_installation_id: 0,
        last_error:
          "fatal: could not read Username for 'https://github.com': terminal prompts disabled\nremote: Repository not found.",
      }),
    )
  },
}

// A repository the controlplane holds and has never cloned: no sha, no date.
const never: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    rows(client)
    client.setQueryData(
      fileKeys.gitSource,
      source({ last_sha: '', last_synced_at: null as never, github_installation_id: 0 }),
    )
  },
}

// Nothing linked yet (a 404 resolves to null): the connect form is the page.
const connect: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    rows(client)
    client.setQueryData(fileKeys.gitSource, null)
  },
}

// The controlplane could not be asked, which is emphatically not "no source".
const unreachable: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: async (client) => {
    rows(client)
    await client.prefetchQuery({
      queryKey: fileKeys.gitSource,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  },
}

// ---------------------------------------------------------------------------
// The plan report
// ---------------------------------------------------------------------------
//
// A plan arrives from a *mutation*, and a mutation result cannot be seeded into
// a QueryClient the way a query's can - which is the same constraint that made
// PlanResult its own module in the first place (see the note at the top of it).
// So the report is handed straight to PlanResult, inside the container chain
// PlanPanel actually puts it in: the page's DetailColumns wide column, a
// DetailSection, and the panel's `Card ... p-4`. Rejected: rendering PlanResult
// at the page width, which would have been a wider column than it ever gets and
// would have hidden exactly the overflow this is looking for.
const ID_PREFIXES = [
  'file./etc/traefik/dynamic/middlewares-ratelimit-eu-central-1-edge-tier-burst-and-average-overrides',
  'file./var/lib/kontrolplane/rendered/observability/node-exporter-textfile-collector-scrape-targets',
  'service.kontrolplane-edge-router-ratelimit-reconciler-eu-central-1-primary-and-standby-unit',
  'package.prometheus-node-exporter-textfile-collector-extras-for-edge-tier-eu-central-1-hosts',
]

const change = (i: number): PlanResource => ({
  id: `${ID_PREFIXES[i % ID_PREFIXES.length]}-${String(i).padStart(2, '0')}.yml`,
  // A verb this build knows for six of eight, then one it does not: planMarker
  // draws that as '?' and the colour map falls through to muted.
  action: (
    ['added', 'removed', 'changed', 'changed', 'added', 'removed', 'changed', 'rotated'] as
      PlanResource['action'][] | string[]
  )[i] as PlanResource['action'],
})

const agent = (n: number, over: Partial<PlanAgent> = {}): PlanAgent => ({
  agent_id: `web-edge-0${n}.eu-central-1.prod.internal.kontrolplane.example`,
  changes: Array.from({ length: 8 }, (_, i) => change(i)),
  unchanged: 41,
  ...over,
})

const report = (over: Partial<PlanReport> = {}): PlanReport => ({
  ref: BRANCH,
  sha: LONG.sha,
  agents: [agent(1), agent(2), agent(3), agent(4)],
  matched: 9,
  changed: 4,
  no_baseline: 0,
  ...over,
})

// One agent whose state would not render at all, which is its own verdict.
const incomplete = report({
  agents: [
    agent(1),
    agent(2, { changes: [], error: LONG.error }),
    agent(3),
    agent(4, { changes: [change(0)], unchanged: 0 }),
  ],
  no_baseline: 1,
})

const planCase = (r: PlanReport): Omit<PageCase, 'name' | 'width'> => ({
  path: '/source',
  destinations,
  component: () => (
    <DetailColumns aside={<div />}>
      <DetailSection label="plan a ref">
        <Card className="gap-0 space-y-4 p-4">
          <PlanResult report={r} />
        </Card>
      </DetailSection>
    </DetailColumns>
  ),
})

describe('source page layout', () => {
  it.each([
    ['source-desktop', base, undefined],
    ['source-narrow', base, 560],
    ['source-failed-desktop', failed, undefined],
    ['source-failed-narrow', failed, 560],
    ['source-auth-failed-narrow', authFailed, 560],
    ['source-never-desktop', never, undefined],
    ['source-never-narrow', never, 560],
    ['source-connect-desktop', connect, undefined],
    ['source-connect-narrow', connect, 560],
    ['source-unreachable-desktop', unreachable, undefined],
    ['source-unreachable-narrow', unreachable, 560],
    ['plan-desktop', planCase(report()), undefined],
    ['plan-narrow', planCase(report()), 560],
    ['plan-incomplete-desktop', planCase(incomplete), undefined],
    ['plan-incomplete-narrow', planCase(incomplete), 560],
    ['plan-clean-narrow', planCase(report({ agents: [], changed: 0 })), 560],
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

// ---------------------------------------------------------- typical content
//
// §8: everything above is adversarial by design - a 130-character repo url
// with a token in its userinfo, a 52-character branch, resource ids past 100
// characters - and it only proved nothing is clipped. This is the repository an
// operator actually has: a short name on `main`, and a plan whose resource ids
// are the paths the fleet really renders.
const typicalSource = (over: Partial<GitSource> = {}): GitSource =>
  ({
    ...source(),
    repo: 'https://github.com/kontrolplane/infrastructure.git',
    branch: 'main',
    last_sha: 'a1b2c3d4e5f6a7b8',
    ...over,
  }) as GitSource

const typicalBase: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    rows(client)
    client.setQueryData(fileKeys.gitSource, typicalSource())
  },
}

const TYPICAL_IDS = [
  'file./etc/traefik/traefik.yml',
  'file./etc/nginx/nginx.conf',
  'service.traefik',
  'package.prometheus-node-exporter',
  'file./etc/hosts',
  'service.nginx',
]

const typicalReport: PlanReport = {
  ref: 'main',
  sha: 'a1b2c3d4e5f6a7b8',
  agents: [
    {
      agent_id: 'web-01',
      changes: TYPICAL_IDS.map((id, i) => ({
        id,
        action: (
          ['changed', 'added', 'removed', 'changed', 'added', 'changed'] as PlanResource['action'][]
        )[i],
      })),
      unchanged: 31,
    },
    {
      agent_id: 'db-02.eu-west-1',
      changes: [{ id: 'file./etc/hosts', action: 'changed' }],
      unchanged: 34,
    },
    { agent_id: 'cache-03', changes: [], unchanged: 35 },
  ],
  matched: 3,
  changed: 2,
  no_baseline: 0,
}

describe('source page wrapping quality', () => {
  it.each([
    ['source-typical-desktop', typicalBase, undefined],
    ['plan-typical-desktop', planCase(typicalReport), undefined],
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
