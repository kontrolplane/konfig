import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Account, User } from '@/lib/api/types'
import { ApiError, TRANSPORT_ERROR_MESSAGE, TRANSPORT_STATUS } from '@/lib/api'
import { AuthContext } from '@/lib/auth-session'
import { userKeys } from '@/features/account/queries'
import { versionKeys } from '@/features/settings/queries'
import type { BuildInfo } from '@/features/settings/version'
import { View as AccountView } from '@/features/account/views/View'
import { View as Settings } from '@/features/settings/views/View'
import { BuildVersions } from '@/features/settings/components/BuildVersions'

// Writes /account and /settings to .html for a WebKit render. Not an assertion
// test: the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The account page reads the session as well as /user: `account?.email`,
// `account?.organisation_id` and `account?.role` are what the "details" list
// falls back to while the read is in flight or after it failed, and
// `account?.avatar_color` is what keeps the avatar coloured then. With no
// session those rows render empty and the pending and failed cases would audit
// a narrower list than an operator sees.
//
// The context is supplied directly rather than through AuthProvider, for the
// reason agent-detail.audit.test.tsx gives: the provider derives its account
// from `document.cookie`, and planting a `document` on this renderer's globals
// is what makes @tanstack/router-core decide it is in a browser and reach for
// `window` (`isServer ?? typeof document === 'undefined'`) - which threw before
// the router could be built. Confirmed here, not assumed: every case failed
// that way on the first run.
const SESSION = {
  account: {
    id: 'u-1',
    organisation_id: '3f1d8c02-9b47-4a6e-8d12-0c7a5e9b4f38',
    email: LONG.email,
    role: 'owner',
    first_name: 'Adelheid-Wilhelmina',
    last_name: 'Lovelace-Hinterberger',
    avatar_color: '#000000',
  } as Account,
  isAuthenticated: true,
  logout: async () => {},
  refresh: () => {},
}

// A 1x1 png, so `user.avatar` is truthy and the picture row renders both of its
// buttons - "change picture" and "remove picture" - which is the crowded
// reading. An empty avatar renders one button and audits the easy case.
const AVATAR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

// The longest each field really gets: a double-barrelled name in both halves
// (the sidebar, the audit log and this page all render the pair joined), and
// LONG.email, which is the 48-character address the harness keeps for exactly
// the `break-all` question below.
const user: User = {
  id: 'u-1',
  organisation_id: SESSION.account.organisation_id,
  email: LONG.email,
  role: 'owner',
  first_name: 'Adelheid-Wilhelmina',
  last_name: 'Lovelace-Hinterberger',
  avatar: AVATAR,
  avatar_color: '#000000',
  provider: 'github-enterprise-cloud',
  created_at: '2024-03-11T09:14:02Z',
} as User

const account = (name: string, width: number | undefined, roll: Roll): PageCase => ({
  name,
  width,
  path: '/account',
  // A provider, because `useAuth` throws outside one and every reading of this
  // page calls it.
  component: () => (
    <AuthContext.Provider value={SESSION}>
      <AccountView />
    </AuthContext.Provider>
  ),
  seed: async (client) => {
    if (roll === 'loaded') client.setQueryData(userKeys.current, user)
    if (roll === 'failed') {
      await client.prefetchQuery({
        queryKey: userKeys.current,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    }
    // 'pending' seeds nothing: no data and no error is the in-flight reading.
  },
})

type Roll = 'loaded' | 'pending' | 'failed'

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------

// A stamped console build. `consoleBuild` reads index.html's konfig-build
// <meta>, which no test run has, so it is the local "dev" build - so through the page
// itself every reading collapses to "unstamped, nothing to compare" and the skew
// warning, the version badge and the platform row are all unreachable. The
// `build` prop exists for this (BuildVersions says so), so the readings that
// matter are rendered through the component the page renders.
const consoleSide: BuildInfo = {
  version: 'v3.7.13-RC2',
  commit: LONG.sha,
  date: '2026-09-13T17:42:09Z',
  modified: true,
}

const controlplaneSide: BuildInfo = {
  version: 'v3.6.0',
  commit: '1b83d5604fa219c8e73b0d4152a6e8f99f2c4a7e',
  date: '2026-08-02T11:05:44Z',
  go: 'go1.23.4',
  platform: 'linux/amd64',
}

// What `debug.ReadBuildInfo` reports for a controlplane built from a working
// tree, plus the two unbounded wire strings the platform row renders: a full go
// version and a platform triple. Both arrive straight off /version.
const develSide: BuildInfo = {
  version: '(devel)',
  commit: 'e8f99f2c4a7e1b83d5604fa219c8e73b0d4152a6',
  date: '2026-09-14T06:00:00Z',
  go: 'go1.24.0 X:rangefunc,synctest (devel go1.25-9f2c4a7e1b 2026-09-01T08:14:22Z)',
  platform: 'linux/arm64 (aarch64-unknown-linux-gnu, glibc 2.39)',
}

// A go module pseudo-version, which is what both halves report when the stack
// is built with `go build` off a branch rather than off a tag. 33 characters
// with no space in it, and the string the "both sides report <badge>" sentence
// puts inside a Badge.
const PSEUDO = 'v0.0.0-20260914081422-9f2c4a7e1b83'

const build = (name: string, width: number | undefined, roll: BuildRoll): PageCase => ({
  name,
  width,
  path: '/settings',
  // Wrapped the way the settings page wraps it, so the card gets the width the
  // page really gives it.
  component: () => (
    <div className="space-y-6">
      <BuildVersions
        build={roll === 'pseudo' ? { ...consoleSide, version: PSEUDO } : consoleSide}
      />
    </div>
  ),
  seed: async (client) => {
    if (roll === 'skewed') client.setQueryData(versionKeys.controlplane, controlplaneSide)
    if (roll === 'matched') {
      client.setQueryData(versionKeys.controlplane, { ...controlplaneSide, version: 'v3.7.13-RC2' })
    }
    if (roll === 'pseudo') {
      client.setQueryData(versionKeys.controlplane, { ...controlplaneSide, version: PSEUDO })
    }
    if (roll === 'devel') client.setQueryData(versionKeys.controlplane, develSide)
    if (roll === 'failed') {
      // An ApiError of kind 'transport', not a bare TypeError: `failureReason`
      // reads `isTransportError`, which tests `kind` on an ApiError, so a
      // TypeError lands in the 'refused' branch and renders the other
      // sentence. Found in the render - the first pass at this seeded a
      // TypeError and got "the controlplane answered".
      await client.prefetchQuery({
        queryKey: versionKeys.controlplane,
        queryFn: () =>
          Promise.reject(
            new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport' }),
          ),
      })
    }
    // 'pending' seeds nothing.
  },
})

type BuildRoll = 'skewed' | 'matched' | 'pseudo' | 'devel' | 'failed' | 'pending'

const settings = (name: string, width: number | undefined): PageCase => ({
  name,
  width,
  path: '/settings',
  component: Settings,
  // develSide, not controlplaneSide: the platform row's two cells are the
  // longest unbounded wire strings this page renders, so seeding them here puts
  // the hardest wrapping case on the page render instead of in a case of its
  // own.
  seed: (client) => {
    client.setQueryData(versionKeys.controlplane, develSide)
  },
})

describe('account layout', () => {
  it.each([
    ['account-desktop', undefined, 'loaded'],
    ['account-narrow', 560, 'loaded'],
  ])('writes %s', async (name, width, roll) => {
    await writePage(account(name as string, width as number | undefined, roll as Roll), OUT)
  })
})

describe('settings layout', () => {
  it.each([
    ['settings-desktop', undefined],
    ['settings-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(settings(name as string, width as number | undefined), OUT)
  })

  // Two build readings the page itself cannot reach, because vite's define hands
  // every test run an unstamped console build: `skewed` is the one that raises
  // the Alert, and `pseudo` is the one that puts a 33-character wire string
  // inside the Badge. Both at 560, which is the strict width.
  it.each([
    ['build-skewed-narrow', 560, 'skewed'],
    ['build-pseudo-narrow', 560, 'pseudo'],
  ])('writes %s', async (name, width, roll) => {
    await writePage(build(name as string, width as number | undefined, roll as BuildRoll), OUT)
  })
})
