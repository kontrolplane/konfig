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
import { Package } from 'lucide-react'

import type { Module, Profile } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Table, TableHeader } from '@/components/ui/table'
import { ListBody } from '@/components/List'

import { profileKeys } from '@/features/profiles/queries'
import { agentKeys } from '@/features/agents/queries'
import { defaultLiteral, isRequired, requiredCount } from './parameters'
import { moduleKeys } from './queries'
import { View as List } from './views/View'
import { View as Detail } from './views/Detail'

// A module is a bundle of config made reusable *with parameters*, so this
// feature's whole job is rendering a parameter contract correctly - and the
// contract has more states than it looks like. A parameter is required (no
// default at all), or optional with a default, and an optional default is
// routinely one of the values that renders as nothing if it is handed straight
// to JSX: the empty string, a space, `false`, `0`.
//
// The difference matters more here than on most pages, because what the
// operator does next is type. "no default" tells them to pass an argument the
// module never asked for; a blank beside a parameter name tells them the module
// will render nothing where it will actually render `false`. Either way the
// console has talked them into changing a konfig.hcl that was right.

// Without this a seeded failure renders as the loading skeleton, because React
// Query optimistically resets a failed query to pending when an observer mounts
// - and every "the error reading is on screen" assertion then passes against
// three grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const MODULE_ID = 'm-1'

// One module carrying every shape a parameter contract can take. `AWS_REGION` is
// uppercase on purpose: it is the identifier an operator has to type back into
// an include, index.css lowercases a good deal of the console's chrome, and a
// parameter rendered as `aws_region` is a different name from the one the module
// declares.
const nginx: Module = {
  id: MODULE_ID,
  name: 'nginx',
  document: 'resource "file" "conf" {\n  path = "/etc/nginx/nginx.conf"\n}',
  document_path: 'modules/nginx.hcl',
  parameters: [
    // Required: no `default` key at all, which is what a nil *string marshals
    // to through `omitempty`.
    { name: 'AWS_REGION' },
    { name: 'port', default: '8080' },
    // The three optional defaults that render as nothing, or as a bare `=`,
    // when they are not handled.
    { name: 'suffix', default: '' },
    { name: 'padding', default: ' ' },
    { name: 'debug', default: 'false' },
    { name: 'retries', default: '0' },
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
}

// The same module as it would arrive if anything upstream ever sent a default
// as a JSON scalar rather than a string. The api type says `string`, so this
// needs a cast to exist at all - which is the point: the cast is what a laxer
// decoder does silently, and `{false}` renders as the empty string in JSX while
// `{0}` renders as "0", so the two would disagree about their own falsiness on
// the same page.
const wireModule: Module = {
  ...nginx,
  parameters: [
    { name: 'strict', default: false as unknown as string },
    { name: 'retries', default: 0 as unknown as string },
  ],
}

const webProfile: Profile = {
  id: 'p-1',
  name: 'web',
  document: '',
  selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
  priority: 10,
  includes: [{ module: 'nginx', args: { port: '80' } }],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as Profile

// Every destination either page links to. The router resolves each `to` at
// render and an unknown one throws into the error boundary, which renders an
// empty string - and an empty string satisfies every `not.toContain` below.
const DESTINATIONS = [
  '/agents',
  '/documentation',
  '/modules',
  '/modules/$moduleId',
  '/profiles',
  '/profiles/$profileId',
  '/values',
] as const

type Page = 'list' | 'detail'
type State =
  // The modules query itself, which is what the page's own three readings hang
  // off.
  | 'loaded'
  | 'loading'
  | 'failed'
  | 'gone'
  | 'wire-scalars'
  // The profiles query, which only the "used by" panel depends on.
  | 'no-includes'
  | 'profiles-failed'
  | 'profiles-loading'

async function render(page: Page, state: State): Promise<{ markup: string; text: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  client.setQueryData(agentKeys.all, [])

  if (state === 'profiles-failed') {
    await client.prefetchQuery({
      queryKey: profileKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'no-includes') {
    client.setQueryData(profileKeys.all, [])
  } else if (state !== 'profiles-loading') {
    client.setQueryData(profileKeys.all, [webProfile])
  }

  if (state === 'failed') {
    await client.prefetchQuery({
      queryKey: moduleKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'gone') {
    client.setQueryData(moduleKeys.all, [])
  } else if (state !== 'loading') {
    client.setQueryData(moduleKeys.all, [state === 'wire-scalars' ? wireModule : nginx])
  }

  const path = page === 'list' ? '/modules' : '/modules/$moduleId'
  const rootRoute = createRootRoute()
  const routes = DESTINATIONS.filter((destination) => destination !== path).map((destination) =>
    createRoute({ getParentRoute: () => rootRoute, path: destination }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path,
        component: page === 'list' ? List : Detail,
      }),
      ...routes,
    ]),
    history: createMemoryHistory({
      initialEntries: [page === 'list' ? '/modules' : `/modules/${MODULE_ID}`],
    }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A component that throws renders as the empty string inside the router's
  // boundary, and the empty string contains nothing at all - so it would pass
  // every absence assertion in this file without rendering a page.
  expect(markup.length).toBeGreaterThan(500)

  return {
    markup,
    text: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

describe('a parameter default', () => {
  // The assertion this file exists for. Each of these is a declaration the
  // operator wrote, and each of them renders as nothing - or as a bare `=`,
  // which reads as a rendering fault - if the value reaches JSX unguarded.
  it('is rendered for every falsy value it can legitimately hold', async () => {
    const { text } = await render('detail', 'loaded')

    // An ordinary default, so the shape of the reading is pinned before the
    // awkward ones are compared against it.
    expect(text).toContain('= 8080')
    // `default = ""` is a real declaration - "optional, and empty unless
    // passed" - and the reason the controlplane models Default as a pointer.
    // Quoted, because a bare `=` with nothing after it is indistinguishable
    // from a bug.
    expect(text).toContain('= ""')
    // Whitespace is the same case wearing a disguise: HTML folds runs of
    // space, so `default = " "` reached the page as that same bare `=`.
    expect(text).toContain('= " "')
    // And the two that look falsy but are ordinary strings on the wire. Worth
    // pinning because the obvious "is there a default?" test - `!p.default` -
    // catches neither of them but does catch the empty string above.
    expect(text).toContain('= false')
    expect(text).toContain('= 0')
  })

  // The falsy default the *type* says cannot happen. If it ever does, `{false}`
  // renders as nothing at all and the console reports a parameter that defaults
  // to `false` as one that defaults to blank - which is the opposite of the
  // truth about what the module puts on a machine.
  it('survives arriving as a json scalar rather than a string', async () => {
    const { text } = await render('detail', 'wire-scalars')

    expect(text).toContain('= false')
    expect(text).toContain('= 0')
    // And neither is mistaken for "no default given".
    expect(text).not.toContain('required')
  })

  // The other half, and the one that decides what the operator types: a
  // parameter with no default at all must not look like one whose default
  // happens to print as nothing.
  it('reads differently from a parameter that has none', async () => {
    const { text } = await render('detail', 'loaded')

    // The required parameter is named as required, in a word rather than by the
    // absence of a value.
    expect(text).toContain('required')
    // Exactly one of the six is, and the meta strip agrees with the panel. A
    // count that disagreed with the badges would be the same bug reported twice
    // and answered differently.
    expect(text).toContain('6 parameters')
    expect(text).toContain('1 required')
    // The identifier keeps its own casing: it is what has to be typed back into
    // an include, and `aws_region` is a different name from `AWS_REGION`.
    expect(text).toContain('AWS_REGION')
  })

  // Pure, because these are values rather than markup, and because the two
  // rendered assertions above cannot distinguish "handled" from "handled by
  // accident".
  it('is classified the same way the controlplane classifies it', () => {
    expect(isRequired({ name: 'a' })).toBe(true)
    expect(isRequired({ name: 'a', default: undefined })).toBe(true)
    // A JSON null, should the `omitempty` on the wire ever be dropped: the same
    // nil pointer, so the same reading.
    expect(isRequired({ name: 'a', default: null as unknown as string })).toBe(true)

    // Every one of these is a *declared* default, so none of them is required.
    // `!parameter.default` would answer true for the first three.
    expect(isRequired({ name: 'a', default: '' })).toBe(false)
    expect(isRequired({ name: 'a', default: false as unknown as string })).toBe(false)
    expect(isRequired({ name: 'a', default: 0 as unknown as string })).toBe(false)
    expect(isRequired({ name: 'a', default: '8080' })).toBe(false)

    expect(requiredCount(nginx.parameters)).toBe(1)
    expect(requiredCount(undefined)).toBe(0)
    expect(requiredCount([])).toBe(0)
  })

  it('is written out so that no legitimate value renders as nothing', () => {
    expect(defaultLiteral('8080')).toBe('8080')
    expect(defaultLiteral('')).toBe('""')
    expect(defaultLiteral(' ')).toBe('" "')
    expect(defaultLiteral('\t\n')).toBe('"\\t\\n"')
    expect(defaultLiteral(false)).toBe('false')
    expect(defaultLiteral(0)).toBe('0')
    // Nothing here is allowed to answer the empty string, which is the only
    // return value that would reach the page as the bare `=` this function
    // exists to prevent.
    for (const value of ['', ' ', '\t', false, 0, '0', 'false'])
      expect(defaultLiteral(value)).not.toBe('')
  })

  // A module that declares none is a fixed bundle, which is a fact about the
  // repo rather than a panel that failed to load.
  it('is absent as an empty state, not as a blank card', async () => {
    const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
    client.setQueryData(moduleKeys.all, [{ ...nginx, parameters: [] }])
    client.setQueryData(profileKeys.all, [webProfile])
    client.setQueryData(agentKeys.all, [])

    const rootRoute = createRootRoute()
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({
          getParentRoute: () => rootRoute,
          path: '/modules/$moduleId',
          component: Detail,
        }),
        ...DESTINATIONS.filter((d) => d !== '/modules/$moduleId').map((d) =>
          createRoute({ getParentRoute: () => rootRoute, path: d }),
        ),
      ]),
      history: createMemoryHistory({ initialEntries: [`/modules/${MODULE_ID}`] }),
    })
    await router.load()

    const text = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>,
    ).replace(/<[^>]+>/g, ' ')

    expect(text).toContain('this module takes no parameters')
    expect(text).not.toContain('required')
  })
})

describe('the module detail page', () => {
  // §1's four readings, and the pair that used to be one: a failed fetch leaves
  // the module undefined exactly as a deleted one does, so branching on
  // `!module` first told an operator their module "may have been removed from
  // the git source" when the controlplane had simply not answered.
  it('separates a fetch that failed from a module that is gone', async () => {
    const failed = await render('detail', 'failed')
    const gone = await render('detail', 'gone')

    expect(failed.text).toContain('could not load this module')
    expect(failed.text).toContain('the request to the controlplane failed')
    expect(failed.text).not.toContain('module not found')
    expect(failed.text).not.toContain('removed from the git source')

    expect(gone.text).toContain('module not found')
    // konfig.hcl is the only place a module is declared and nothing in the
    // console or the api can write one, so the git-source reason is the true
    // one here - unlike an agent, which goes missing by being deregistered.
    expect(gone.text).toContain('removed from the git source')
    expect(gone.text).not.toContain('could not load this module')
  })

  it('offers a way back from either dead end', async () => {
    expect((await render('detail', 'failed')).text).toContain('back to modules')
    expect((await render('detail', 'gone')).text).toContain('back to modules')
  })

  // The first load keeps the page's chrome, so an operator watching a slow
  // controlplane can still leave, and announces what is on its way rather than
  // rendering six unannounced grey bars.
  it('keeps its back link while loading, and says what it is loading', async () => {
    const { markup, text } = await render('detail', 'loading')

    expect(text).toContain('loading module')
    expect(text).toContain('modules')
    expect(markup).toContain('aria-busy="true"')
    expect(text).not.toContain('module not found')
    expect(text).not.toContain('could not load this module')
  })

  // Pairwise, because "the wrong sentence is absent" is the weaker half of the
  // promise: four readings that are all the same page would satisfy every
  // assertion above.
  it('renders four distinguishable readings', async () => {
    const bodies = Object.entries({
      loading: (await render('detail', 'loading')).text,
      failed: (await render('detail', 'failed')).text,
      gone: (await render('detail', 'gone')).text,
      loaded: (await render('detail', 'loaded')).text,
    })

    for (const [name, body] of bodies)
      for (const [other, otherBody] of bodies) if (name !== other) expect(body).not.toBe(otherBody)
  })

  // The profiles are a second query, and the panel that depends on them has
  // three readings of its own. All three used to be the same quiet card, so a
  // failed profile list read as "no profile includes this module" - a statement
  // about the operator's repo rather than about the controlplane, and the one
  // that sends them to fix a konfig.hcl that is fine.
  it('separates a failed profile list from a module nothing includes', async () => {
    const failed = await render('detail', 'profiles-failed')
    const none = await render('detail', 'no-includes')
    const loading = await render('detail', 'profiles-loading')

    expect(failed.text).toContain('profiles unavailable')
    expect(failed.text).toContain('the request to the controlplane failed')
    expect(failed.text).not.toContain('no profile includes this module')

    expect(none.text).toContain('no profile includes this module')
    expect(none.text).not.toContain('profiles unavailable')

    expect(loading.text).toContain('loading the profiles that include this module')
    expect(loading.text).not.toContain('no profile includes this module')
    expect(loading.text).not.toContain('profiles unavailable')

    // The flow strip at the top of the page draws its first stage from the same
    // list and had the same bug: `usedBy.length === 0` on a list that has not
    // arrived opened the chain with "no profile includes it", which is a finding
    // about the repo stated from no evidence.
    expect(none.text).toContain('no profile includes it')
    for (const body of [failed, loading]) {
      expect(body.text).not.toContain('no profile includes it')
      expect(body.text).toContain('the profiles that include it')
    }

    // The module itself is still on the page in all three: the profile list
    // being down is not a reason to hide a document and a parameter contract
    // that loaded fine.
    for (const body of [failed, none, loading]) {
      expect(body.text).toContain('nginx')
      expect(body.text).toContain('AWS_REGION')
    }
  })

  it('names the profile that includes it, and links to it', async () => {
    const { markup, text } = await render('detail', 'loaded')

    expect(text).toContain('web')
    expect(markup).toContain('href="/profiles/p-1"')
    expect(text).not.toContain('no profile includes this module')
  })

  // The document pane is the widest thing on the page and the only place a
  // 200-column config line can appear, so it has to scroll inside its own
  // container rather than making the page body scroll (§6).
  it('scrolls its document inside its own pane', async () => {
    const { markup } = await render('detail', 'loaded')

    expect(markup).toContain('overflow-x-auto')
    expect(markup).toContain('/etc/nginx/nginx.conf')
  })
})

describe('the modules list', () => {
  it('renders a module with its parameter names', async () => {
    const { markup, text } = await render('list', 'loaded')

    expect(text).toContain('nginx')
    expect(text).toContain('AWS_REGION')
    expect(markup).toContain('href="/modules/m-1"')
    expect(text).not.toContain('no modules yet')
  })

  // Three readings for one column, because two of them used to be a bare dash:
  // a profile list that had not arrived yet and one that had stopped answering
  // both rendered as "—", so the console could not say which.
  it('separates a failed profile list from a module nothing includes', async () => {
    const failed = await render('list', 'profiles-failed')
    const none = await render('list', 'no-includes')

    expect(failed.text).toContain('the profiles could not be loaded')
    expect(failed.text).not.toContain('no profile includes this module')

    expect(none.text).toContain('no profile includes this module')
    expect(none.text).not.toContain('the profiles could not be loaded')
  })
})

// The no-matches reading, pinned at the props the page hands ListBody rather
// than by typing into the page: there is no DOM in this test run and the search
// text is local state, so there is no way to drive the box from here. What is
// worth pinning is the contract - a filter that excluded everything must not
// render the first-run panel, because an operator who searched and saw "no
// modules yet" reads it as an empty repo and goes looking for a sync problem
// that does not exist.
describe('the modules list when a search excludes everything', () => {
  function renderBody(filtered: boolean) {
    return renderToStaticMarkup(
      <Table>
        <TableHeader />
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered={filtered}
          colSpan={6}
          subject="modules"
          empty={{
            icon: Package,
            title: 'no modules yet',
            hint: "declare modules in your config repo's konfig.hcl; the controlplane syncs them here.",
          }}
        />
      </Table>,
    ).replace(/<[^>]+>/g, ' ')
  }

  it('says no modules match the search, and not that there are none', () => {
    expect(renderBody(true)).toContain('no modules match your search')
    expect(renderBody(true)).not.toContain('no modules yet')
  })

  it('still offers the first-run panel when nothing is being filtered', () => {
    expect(renderBody(false)).toContain('no modules yet')
    expect(renderBody(false)).not.toContain('match your search')
  })
})
