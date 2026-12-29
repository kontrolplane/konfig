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

import type { Artifact, GitSource, Module, Profile } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ListBody } from '@/components/List'
import { Table } from '@/components/ui/table'

import { ARTIFACTS_EMPTY, formatBytes } from './artifacts'
import { fileKeys, filesQuery } from './queries'
import { profileKeys } from '@/features/profiles/queries'
import { moduleKeys } from '@/features/modules/queries'
import { View as Files } from './views/View'

// The file store is the content behind every `source = "konfig://…"` in a
// config, which makes two of its columns unlike anything else in the console.
//
// A size carries a unit and a name is a path, and both are *data*: index.css
// names "1.5 KB" arriving as "1.5 kb" as one of the two motivating examples for
// the `data-verbatim` escape hatch, and a path shown as
// `/etc/traefik/traefik.yml` when the store holds `/etc/Traefik/traefik.yml`
// sends an operator looking for a file that does not exist.
//
// The other thing this page owns is the console's most consequential button.
// Deleting an artifact removes bytes that live configs reference by URL, so it
// can break a converge on every host that pulls it - which is why "what
// references this" must never read as "nothing" on the strength of a failed
// request.

// React Query resets a failed query to pending as soon as an observer mounts,
// because it intends to retry it. Without this every error case below renders as
// three grey bars and asserts nothing.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// A digest long enough to be truncated, so the preview and the full value are
// distinguishable in the markup.
const HASH = 'a'.repeat(24) + 'b'.repeat(40)

const artifact = (name: string, size: number, id = name): Artifact =>
  ({
    id,
    name,
    hash: HASH,
    size,
    created_at: '2026-09-01T08:00:00Z',
    updated_at: '2026-09-01T08:00:00Z',
  }) as Artifact

// Deliberately mixed case, and deliberately path-shaped: this is the exact
// value the lowercase rule would misreport.
const TRAEFIK = 'etc/Traefik/traefik.yml'
const MOTD = 'etc/MOTD'

const STORE = [artifact(TRAEFIK, 1536), artifact(MOTD, 512)]

const profile = (name: string, document: string): Profile =>
  ({ id: name, name, document }) as Profile

// base64url of UTF-8 bytes, which is what a JWT segment is. Copied in spirit
// from lib/auth.test.tsx: the console never verifies the signature, which is the
// whole reason the role claim is a display value and not a permission.
function segment(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const HEADER = segment(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))

function cookieFor(role: string): string {
  const claims = {
    user_id: 'u-1',
    organisation_id: 'o-1',
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
  }
  return `Authorization=${HEADER}.${segment(JSON.stringify(claims))}.not-a-real-signature`
}

// There is no jsdom here, so the document is stood up by hand the way
// features/list-failure.test.tsx and lib/auth.test.tsx both do it. `null` is the
// no-document case that file deliberately exercises: no cookie, no account, and
// therefore no delete column.
function withDocument<T>(cookie: string | null, run: () => T): T {
  const had = 'document' in globalThis
  const previous = had ? Reflect.get(globalThis, 'document') : undefined

  if (cookie === null) {
    if (had) Reflect.deleteProperty(globalThis as never, 'document')
  } else {
    Object.defineProperty(globalThis, 'document', { value: { cookie }, configurable: true })
  }

  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', { value: previous, configurable: true })
    else Reflect.deleteProperty(globalThis as never, 'document')
  }
}

interface Reads {
  // 'pending' leaves the store unseeded, 'failed' rejects it.
  files?: Artifact[] | 'pending' | 'failed'
  // The two config reads the "used by" column is derived from. 'failed' is the
  // state this page has to keep distinguishable from "referenced by nothing".
  profiles?: Profile[] | 'pending' | 'failed'
  modules?: Module[] | 'pending' | 'failed'
  gitSource?: GitSource | null
  // The cookie the account is decoded from, or null for no document at all.
  cookie?: string | null
}

async function seed(client: QueryClient, key: readonly unknown[], state: unknown) {
  if (state === 'pending') return
  if (state === 'failed') {
    await client.prefetchQuery({
      queryKey: key,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
    return
  }
  client.setQueryData(key, state)
}

async function render(reads: Reads = {}): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  await seed(client, filesQuery().queryKey, reads.files ?? STORE)
  await seed(client, profileKeys.all, reads.profiles ?? [])
  await seed(client, moduleKeys.all, reads.modules ?? [])
  client.setQueryData(fileKeys.gitSource, reads.gitSource ?? null)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/files', component: Files }),
      // Every destination the page links to. An unknown `to` throws into the
      // router's boundary, which renders as the empty string - and an empty
      // string satisfies every negative assertion here without rendering a page.
      ...['/source', '/profiles', '/agents', '/documentation'].map((path) =>
        createRoute({ getParentRoute: () => rootRoute, path }),
      ),
    ]),
    history: createMemoryHistory({ initialEntries: ['/files'] }),
  })
  await router.load()

  const markup = withDocument(reads.cookie ?? null, () =>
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

  expect(markup.length).toBeGreaterThan(500)

  return {
    markup,
    body: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

// The opening tag of the element whose text begins at `text`.
//
// The lowercase rule is CSS, so a string render cannot observe the mis-casing
// itself - `1.5 KB` is in the markup either way. What it can observe is whether
// the one thing that switches the rule off is present on the element carrying
// the value, which is the actual contract between this page and index.css.
function tagAround(markup: string, text: string): string {
  const at = markup.indexOf(text)
  expect(at, `${text} is not in the markup`).toBeGreaterThan(-1)
  const open = markup.lastIndexOf('<', at)
  return markup.slice(open, markup.indexOf('>', open) + 1)
}

describe('sizes and paths as data', () => {
  // Pure, so it is asserted directly rather than through a render: this string
  // is the one index.css names as its example, and the casing of the unit is the
  // whole of it.
  it('formats a size with the unit the shell tools print', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
    // Lowercase would be a different unit; it is also the exact mis-render
    // data-verbatim exists to prevent.
    expect(formatBytes(1536)).not.toBe('1.5 kb')
  })

  it('exempts the size cell and the store total from the lowercase rule', async () => {
    const { markup, body } = await render()

    expect(body).toContain('1.5 KB')
    expect(body).toContain('512 B')
    // 1536 + 512, so the total is a different string from either row's size and
    // the lookup below cannot match the wrong element.
    expect(body).toContain('2.0 KB stored')

    expect(tagAround(markup, '1.5 KB<')).toContain('data-verbatim')
    expect(tagAround(markup, '2.0 KB stored')).toContain('data-verbatim')
  })

  // A path shown in the wrong case sends an operator looking for a file that is
  // not there, so the name is asserted character for character - including in
  // the delete button's accessible name, which is the one place it lands inside
  // a `button`, and `button` is a lowercasing selector.
  it('keeps a mixed-case path in its own casing everywhere it appears', async () => {
    const { body, markup } = await render({ cookie: cookieFor('owner') })

    expect(body).toContain(TRAEFIK)
    expect(body).toContain(MOTD)
    expect(body).not.toContain('etc/traefik/traefik.yml')
    expect(body).not.toContain('etc/motd')
    expect(markup).toContain(`aria-label="delete ${TRAEFIK}"`)
  })

  // The hash column shows a prefix, so the assertion that matters is that the
  // whole digest is still reachable without a mouse: HintTooltip renders it as
  // sr-only text beside the trigger as well as in the panel, which is what
  // survives the console's tooltip preference being off.
  it('shows a hash prefix and keeps the whole digest readable', async () => {
    const { body } = await render()

    expect(body).toContain(`${HASH.slice(0, 12)}…`)
    expect(body).toContain(HASH)
  })

  // One copy button per row, each naming its artifact: forty buttons all
  // called "copy" are indistinguishable in a screen reader's list of controls.
  it('offers a copy of the whole digest, named for its artifact', async () => {
    const { markup } = await render()

    expect(markup).toContain(`aria-label="copy the sha256 of ${TRAEFIK}"`)
    expect(markup).toContain(`aria-label="copy the sha256 of ${MOTD}"`)
  })
})

describe('the delete column', () => {
  // The case features/list-failure.test.tsx deliberately exercises: no
  // document, therefore no cookie, therefore no account. An account the console
  // cannot read must fail closed.
  it('is absent when the account cannot be read', async () => {
    const { markup, body } = await render({ cookie: null })

    expect(body).toContain(TRAEFIK)
    expect(markup).not.toContain('aria-label="delete')
  })

  it('is absent for a member', async () => {
    const { markup } = await render({ cookie: cookieFor('member') })

    expect(markup).not.toContain('aria-label="delete')
  })

  // A git source owns files/ once it is set, so the controlplane refuses a
  // delete here with a 409: the column goes rather than offering a button whose
  // only answer is a refusal.
  it('is absent for a manager when a git source owns the store', async () => {
    const { markup } = await render({
      cookie: cookieFor('owner'),
      gitSource: { repo: 'acme/config', branch: 'main' } as GitSource,
    })

    expect(markup).not.toContain('aria-label="delete')
  })

  // The contrast, and the reason the three assertions above are about which
  // state rendered rather than about a string that is simply absent: the column
  // is genuinely reachable.
  it('is offered to a manager on a store no repo owns', async () => {
    const { markup } = await render({ cookie: cookieFor('owner') })

    expect(markup).toContain(`aria-label="delete ${TRAEFIK}"`)
    expect(markup).toContain(`aria-label="delete ${MOTD}"`)
  })
})

describe('what references an artifact', () => {
  it('names the profiles and modules that pull it', async () => {
    const { body } = await render({
      profiles: [profile('web', `file "a" { source = "konfig://${TRAEFIK}" }`)],
    })

    expect(body).toContain('referenced by profile web')
  })

  // The reading that has to be reachable, because it is the one that says a
  // delete is safe.
  it('says nothing references it when nothing does', async () => {
    const { body } = await render()

    expect(body).toContain(`no profile or module references konfig://${TRAEFIK}`)
  })

  // And the reading that must never be mistaken for it. "referenced by 0
  // profiles" shown because the profiles request failed is what green-lights a
  // deletion that breaks a converge on every host pulling the artifact, so a
  // failed config read has to say so.
  it('does not read as unreferenced when the profiles request failed', async () => {
    const { body } = await render({ profiles: 'failed' })

    expect(body).toContain('what references this artifact is unknown')
    expect(body).not.toContain('no profile or module references')
    // The rest of the page is unaffected: one failed neighbour must not blank a
    // store that answered.
    expect(body).toContain(TRAEFIK)
    expect(body).toContain('1.5 KB')
  })

  it('reaches the same reading when the modules request failed', async () => {
    const { body } = await render({ modules: 'failed' })

    expect(body).toContain('what references this artifact is unknown')
    expect(body).not.toContain('no profile or module references')
  })

  // A config read still in flight is a third thing again: not unknowable, just
  // not answered yet, and it must not borrow either of the two sentences above.
  it('is neither unreferenced nor unknown while the config reads are in flight', async () => {
    const { body } = await render({ profiles: 'pending', modules: 'pending' })

    expect(body).not.toContain('no profile or module references')
    expect(body).not.toContain('what references this artifact is unknown')
    expect(body).toContain(TRAEFIK)
  })
})

describe('the five states of the store', () => {
  it('announces the first load once and marks the body busy', async () => {
    const { markup, body } = await render({ files: 'pending' })

    expect(markup).toContain('aria-busy="true"')
    expect(body).toContain('loading artifacts')
    // One announcement per surface, not one per skeleton row.
    expect(markup.match(/role="status"/g)?.length ?? 0).toBe(1)
    // "0 B stored" would be a claim about a store that has not answered.
    expect(body).not.toContain('stored')
  })

  // The first-run panel names the git source as the way in, so it links there
  // rather than leaving the operator to find the sidebar entry.
  it('links the first-run panel to the source page', async () => {
    const { markup, body } = await render({ files: [] })

    expect(body).toContain(ARTIFACTS_EMPTY.title)
    expect(markup).toMatch(/<a [^>]*href="\/source"[^>]*>connect a git source<\/a>/)
  })

  it('does not claim a size for a store that failed', async () => {
    const { body } = await render({ files: 'failed' })

    expect(body).toContain('artifacts could not be loaded')
    expect(body).not.toContain('stored')
    expect(body).not.toContain(ARTIFACTS_EMPTY.title)
  })

  // The filtered branch is not reachable from a string render - the search box
  // is component state and there is no DOM to type into - so the two readings
  // are asserted against the page's own ListBody arguments instead. Importing
  // ARTIFACTS_EMPTY rather than re-typing its wording is the point: a copy typed
  // here would keep passing after the page's copy moved on.
  it('keeps the no-matches reading distinct from the first-run panel', () => {
    const shape = { rows: 0, colSpan: 5, subject: 'artifacts', empty: ARTIFACTS_EMPTY } as const
    const state = { isPending: false, isError: false }

    const empty = renderToStaticMarkup(
      <Table>
        <ListBody state={state} filtered={false} {...shape} />
      </Table>,
    )
    const noMatches = renderToStaticMarkup(
      <Table>
        <ListBody state={state} filtered {...shape} />
      </Table>,
    )

    expect(empty).not.toBe(noMatches)
    expect(empty).toContain(ARTIFACTS_EMPTY.title)
    expect(empty).not.toContain('match your search')
    expect(noMatches).toContain('no artifacts match your search')
    expect(noMatches).not.toContain(ARTIFACTS_EMPTY.title)
  })
})
