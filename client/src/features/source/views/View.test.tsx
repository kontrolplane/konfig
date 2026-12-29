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

import { AuthProvider } from '@/lib/auth'
import type { GitSource } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fileKeys } from '@/features/files/queries'
import { moduleKeys } from '@/features/modules/queries'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { profileKeys } from '@/features/profiles/queries'
import { reactorKeys } from '@/features/reactors/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { valueKeys } from '@/features/values/queries'
import { View } from './View'

// The source page is the console's view of the git repository that is the only
// source of truth for the whole product, and every assertion here is about one
// of the two ways it can misreport that.
//
// The first is the five states collapsing. "no git source connected" and "we
// could not ask the controlplane" both leave this page with no repository to
// show, and the first one comes with a form inviting an operator to re-enter
// the repository their entire fleet is configured from. Same story one level
// down, in the inventory: a count that reads 0 because nothing answered says
// the repo declares nothing, which sends someone to a konfig.hcl that is fine.
//
// The second is leaking. The object this page holds carries a webhook secret -
// a capability token: whoever has it can trigger a sync - and the repository
// url it renders can carry a git credential in its userinfo. Neither is ours to
// put on a screen, and `renderToStaticMarkup` returns the page source with its
// attributes, so both are assertable here.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, so without `retryOnMount` off every seeded failure below
// renders as a skeleton and the error assertions pass against grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const TOKEN = 'ghp_0123456789abcdefghij'
const WEBHOOK = 'whsec-0123456789'

const source = (overrides: Partial<GitSource> = {}): GitSource => ({
  id: 'gs-1',
  repo: 'https://github.com/org/config.git',
  branch: 'main',
  webhook_secret: WEBHOOK,
  github_installation_id: 0,
  last_sha: '0123456789abcdef0123456789abcdef01234567',
  last_synced_at: '2026-09-01T10:00:00.000Z',
  last_error: '',
  created_at: '2026-08-01T10:00:00.000Z',
  updated_at: '2026-09-01T10:00:00.000Z',
  ...overrides,
})

// Everything this page links to. The router resolves each `to` at render, and an
// unknown one throws into the boundary - which renders an empty string and would
// satisfy every `not.toContain` in the file.
const DESTINATIONS = [
  '/agents',
  '/automation',
  '/automation/orchestrations',
  '/automation/schedules',
  '/documentation',
  '/files',
  '/modules',
  '/profiles',
  '/values',
] as const

const INVENTORY = [
  profileKeys.all,
  valueKeys.all,
  moduleKeys.all,
  fileKeys.all,
  reactorKeys.all,
  orchestrationKeys.all,
  scheduleKeys.all,
] as const

// The account is read out of the Authorization cookie, and there is no DOM in
// this run. Signed in as an owner, because the manager-gated affordances - the
// sync button, the connect form, the disconnect dialog - are half of what is
// asserted here, and a member sees none of them.
function segment(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const COOKIE = `Authorization=${segment(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${segment(
  JSON.stringify({ user_id: 'u-1', role: 'owner' }),
)}.not-a-real-signature`

function asOwner<T>(run: () => T): T {
  const had = 'document' in globalThis
  Object.defineProperty(globalThis, 'document', { value: { cookie: COOKIE }, configurable: true })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

type Mode = 'pending' | 'failed' | 'unconfigured' | 'configured' | 'inventory-failed'

async function markup(mode: Mode, overrides?: Partial<GitSource>): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (mode === 'failed') {
    await client.prefetchQuery({
      queryKey: fileKeys.gitSource,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (mode === 'unconfigured') {
    // What the query resolves to for an organisation that has never linked a
    // repository: the controlplane answers 404 and features/source/queries.ts
    // turns that one status into a null.
    client.setQueryData(fileKeys.gitSource, null)
  } else if (mode !== 'pending') {
    client.setQueryData(fileKeys.gitSource, source(overrides))
  }

  if (mode === 'configured' || mode === 'inventory-failed') {
    for (const key of INVENTORY) client.setQueryData(key, [])
  }
  if (mode === 'inventory-failed') {
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  }

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/source', component: View }),
      ...DESTINATIONS.map((path) => createRoute({ getParentRoute: () => rootRoute, path })),
    ]),
    history: createMemoryHistory({ initialEntries: ['/source'] }),
  })
  await router.load()

  return asOwner(() =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>,
    ),
  )
}

const text = async (mode: Mode, overrides?: Partial<GitSource>) =>
  (await markup(mode, overrides))
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

describe('the five states of the git source', () => {
  it('keeps the page chrome and announces itself while loading', async () => {
    const body = await text('pending')

    // The header and the pipeline stay: a page that swaps itself for a skeleton
    // loses the one explanation of what a sync does.
    expect(body).toContain('the git repository konfig syncs')
    expect(body).toContain('loading the git source')
    expect(body).not.toContain('no git source connected')
    expect(body).not.toContain('could not load the git source')
  })

  // The bug this page existed with: `gitSourceQuery()` caught every failure into
  // `null`, `null` is also "nothing configured", and so an unreachable
  // controlplane rendered the first-run form. An operator following it re-enters
  // - or mistypes - the repository the entire fleet is configured from.
  it('names the controlplane rather than offering the connect form', async () => {
    const body = await text('failed')

    expect(body).toContain('could not load the git source')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).not.toContain('no git source connected')
    expect(body).not.toContain('connect repository')
  })

  // An error with no way out of it but a reload. The retry is a refetch of the
  // one read, offered next to the reason it is needed.
  it('offers a retry on the failure, and only there', async () => {
    expect(await markup('failed')).toMatch(/<button[^>]*>(?:<svg[\s\S]*?<\/svg>)?retry<\/button>/)
    expect(await text('configured')).not.toMatch(/\bretry\b/)
  })

  it('does offer the connect form when nothing is genuinely configured', async () => {
    const body = await text('unconfigured')

    expect(body).toContain('no git source connected')
    expect(body).toContain('connect repository')
    expect(body).not.toContain('could not load the git source')
  })

  it('never shows both readings at once', async () => {
    const failed = await text('failed')
    const unconfigured = await text('unconfigured')

    expect(failed).not.toBe(unconfigured)
    expect(failed.includes('no git source connected')).toBe(false)
    expect(unconfigured.includes('could not load')).toBe(false)
  })

  it('reports the repository and its panels once it has one', async () => {
    const body = await text('configured')

    expect(body).toContain('github.com/org/config.git')
    expect(body).toContain('synced from this repo')
    expect(body).toContain('plan a ref')
    expect(body).toContain('sync now')
    expect(body).not.toContain('no git source connected')
    expect(body).not.toContain('could not load the git source')
  })

  // "never" is a state, not a failure: the repository is recorded and has not
  // been cloned yet, which is what an operator sees between connecting and the
  // first sync.
  it('distinguishes a source that has never synced from one that failed', async () => {
    const never = await text('configured', { last_synced_at: undefined, last_sha: '' })
    const failed = await text('configured', {
      last_error: 'fatal: could not read Username for https://github.com',
    })

    expect(never).toContain('never')
    expect(never).not.toContain('last sync failed')

    expect(failed).toContain('last sync failed')
    // Git's own message, verbatim: the endpoint answers 502 for a failed sync
    // and lib/api replaces every 5xx body with a generic line, so this card is
    // the only place the reason is readable.
    expect(failed).toContain('could not read Username')
    // And the reading it earns: this looks like a private repo with no app.
    expect(failed).toContain('this looks like a private repository')
  })
})

// The inventory is the page's answer to "what did this repo produce?", and the
// fourteen pending checks it used to carry had no failure half at all.
describe('the inventory', () => {
  it('reads zero and unknown differently', async () => {
    const empty = await text('configured')
    const failed = await text('inventory-failed')

    expect(empty).not.toContain('the controlplane did not answer')
    expect(failed).toContain('the controlplane did not answer for profiles')
    expect(failed).toContain('unknown rather than zero')
    expect(failed).not.toBe(empty)
  })

  // Which list is missing is the difference between "the repo declares no
  // schedules" and "nobody has been told what it declares", so the line names
  // the kinds rather than saying "some counts failed".
  it('names only the kinds that failed', async () => {
    const failed = await text('inventory-failed')
    const named = /did not answer for (.+?), so those counts/.exec(failed)?.[1]

    expect(named).toBe('profiles')
  })
})

// The commit is read against the repository, so the whole sha has to be on the
// page - not only in a native title, which the keyboard cannot reach - and
// copyable, since the next thing done with it is `git show`.
describe('the last synced commit', () => {
  it('shows the short sha and keeps the full one readable', async () => {
    const body = await text('configured')

    expect(body).toContain('0123456')
    expect(body).toContain('0123456789abcdef0123456789abcdef01234567')
  })

  it('offers a labelled copy button for it', async () => {
    expect(await markup('configured')).toContain('aria-label="copy the commit sha"')
  })
})

// Two secrets ride along with this page. Neither is ours to render.
describe('what must never reach the page', () => {
  it('keeps the webhook secret out of the markup', async () => {
    const page = await markup('configured')

    // The capability token in the org's webhook url: whoever reads it can
    // trigger a sync of the fleet's configuration.
    expect(page).not.toContain(WEBHOOK)
    // It rendered, so the assertion above is about a page and not about ''.
    expect(page).toContain('github.com/org/config.git')
  })

  it('masks a credential embedded in the repository url', async () => {
    const page = await markup('configured', {
      repo: `https://x-access-token:${TOKEN}@github.com/org/config.git`,
    })

    // Not on screen, and not in the href either - the link is built without it.
    expect(page).not.toContain(TOKEN)
    expect(page).toContain('•••@github.com/org/config.git')
    expect(page).toContain('href="https://github.com/org/config"')
  })
})
