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

import type { Agent, Value } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Table, TableHeader } from '@/components/ui/table'
import { ListBody } from '@/components/List'
import { Braces } from 'lucide-react'

import { agentKeys } from '@/features/agents/queries'
import { valueKeys } from './queries'
import { View as List } from './views/View'
import { View as Detail } from './views/Detail'

// Values are the one config object in the console that can hold a secret, and
// the product's promise about one is specific: a sealed value's contents never
// leave the controlplane, which is what makes a plan report safe to paste into a
// pull request "even when a change touches a sealed value". The console has to
// hold the same line, and the page is where it would be broken - a ciphertext
// printed beside its badge, tucked into a `title`, or sitting in a collapsed
// element - so these tests read the markup string itself rather than what a
// browser would paint. `renderToStaticMarkup` is exactly the right instrument:
// what it returns is the page source, attributes included.

// Without this a seeded failure renders as the loading skeleton, because React
// Query optimistically resets a failed query to pending when an observer mounts
// - and every "the error reading is on screen" assertion then passes against
// three grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// The ciphertext, and a fragment of it. Both are asserted absent: a page that
// printed the first forty characters of a box and ellipsised the rest would
// still satisfy a test looking for the whole string.
const CIPHERTEXT = 'ENC[c2VhbGVkLXBsYWludGV4dC1ub2JvZHktbWF5LXNlZQ==]'
const CIPHERTEXT_FRAGMENT = 'c2VhbGVkLXBsYWludGV4dC1ub2JvZHktbWF5LXNlZQ'

const VALUE_ID = 'v-1'

const sealedSet: Value = {
  id: VALUE_ID,
  name: 'app-secrets',
  selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
  data: {
    api_key: CIPHERTEXT,
    from_env: 'env://APP_TOKEN',
    log_level: 'debug',
    blank: '',
  },
  priority: 10,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
}

// The same set with nothing in it, which is the reading a sealed value must not
// be confused with: "this value set carries no keys" is a fact about the repo.
const emptySet: Value = { ...sealedSet, data: {} }

const fleet: Agent[] = [
  {
    id: 'a-1',
    name: 'web-01',
    status: 'online',
    organisation_id: '00000000-0000-0000-0000-000000000000',
    last_seen: '2026-01-02T00:00:00Z',
    facts: { role: 'web' },
  } as Agent,
]

// Every destination either page links to. The router resolves each `to` at
// render and an unknown one throws into the error boundary, which renders an
// empty string - and an empty string satisfies every `not.toContain` below.
const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/documentation',
  '/modules',
  '/profiles',
  '/values',
  '/values/$valueId',
] as const

// AuthProvider reads the signed-in account off a cookie at construction, and
// there is no DOM here. The smallest document that satisfies that read is one
// with no cookie, which is the least privileged reading.
function withDocument<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had)
    Object.defineProperty(globalThis, 'document', { value: { cookie: '' }, configurable: true })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

type Page = 'list' | 'detail'
type State = 'sealed' | 'empty-data' | 'loading' | 'failed' | 'gone' | 'fleet-failed'

// Returns the raw markup and the tag-stripped text. The raw string is the one
// the sealed assertions use: a ciphertext in a `title`, an `aria-label`, a
// `data-` attribute or a `value` never appears in the stripped text, and those
// are precisely the places it would hide.
async function render(page: Page, state: State): Promise<{ markup: string; text: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (state === 'fleet-failed') {
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state !== 'loading') {
    client.setQueryData(agentKeys.all, fleet)
  }

  if (state === 'failed') {
    await client.prefetchQuery({
      queryKey: valueKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'gone') {
    client.setQueryData(valueKeys.all, [])
  } else if (state !== 'loading') {
    client.setQueryData(valueKeys.all, [state === 'empty-data' ? emptySet : sealedSet])
  }

  const path = page === 'list' ? '/values' : '/values/$valueId'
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
      initialEntries: [page === 'list' ? '/values' : `/values/${VALUE_ID}`],
    }),
  })
  await router.load()

  const markup = withDocument(() =>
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

describe('a sealed value', () => {
  // The assertion this file exists for. Not "the ciphertext is not visible" -
  // "the ciphertext is not in the page". A collapsed element, an `aria-hidden`
  // wrapper, a `hidden` class, a `title`, a tooltip panel and a `data-`
  // attribute are all in the markup, and therefore in view-source, in the
  // accessibility tree, in a copy-all and in every screenshot tool.
  it('never reaches the markup of the detail page', async () => {
    const { markup } = await render('detail', 'sealed')

    expect(markup).not.toContain(CIPHERTEXT)
    expect(markup).not.toContain(CIPHERTEXT_FRAGMENT)
    expect(markup).not.toContain('ENC[')
  })

  // The same promise on the list, which shows key names, a selector and counts.
  // It searches key names for the same reason: a filter that matched contents
  // would answer, by inclusion or exclusion, whether a set holds a given
  // string.
  it('never reaches the markup of the list page', async () => {
    const { markup } = await render('list', 'sealed')

    expect(markup).not.toContain(CIPHERTEXT)
    expect(markup).not.toContain(CIPHERTEXT_FRAGMENT)
    expect(markup).not.toContain('ENC[')
    // Positively the loaded list, so the absence above is not the absence of a
    // page.
    expect(markup).toContain('app-secrets')
  })

  // Withholding it is only half the job: an operator has to be able to see that
  // the key is sealed, rather than reading a blank cell as a key with no value.
  it('is visibly sealed, and reads differently from an empty one', async () => {
    const { text } = await render('detail', 'sealed')

    expect(text).toContain('sealed')
    expect(text).toContain('contents stay on the controlplane')
    // The key itself is named. Naming resources and never their contents is the
    // whole shape of this feature.
    expect(text).toContain('api_key')
  })

  // The mask is a fixed run of bullets, so it reads as redacted at a glance
  // without saying anything about the value - not even its length - and it is
  // hidden from assistive tech, which hears the sentence instead.
  it('wears a fixed-length mask that carries nothing of the value', async () => {
    const { markup } = await render('detail', 'sealed')

    expect(markup).toMatch(/aria-hidden="true"[^>]*>••••••••</)
    expect(markup).not.toContain('•••••••••')
  })

  // Three facts, three readings. A sealed value rendering as an empty pane says
  // "this key has no content", which is false; an empty string is a literal the
  // operator wrote; and a set with no keys at all is a statement about the repo.
  it('does not read as an empty value or as an empty set', async () => {
    const sealed = await render('detail', 'sealed')
    const noKeys = await render('detail', 'empty-data')

    // The set that does hold keys says nothing about carrying none...
    expect(sealed.text).not.toContain('carries no keys')
    // ...and the empty-string key beside the sealed one has its own words, so
    // the two cannot be confused for each other.
    expect(sealed.text).toContain('empty string')

    // ...while the set with no data at all says exactly that and never mentions
    // a seal.
    expect(noKeys.text).toContain('this value set carries no keys')
    expect(noKeys.text).not.toContain('contents stay on the controlplane')
    expect(sealed.text).not.toBe(noKeys.text)
  })

  // The clipboard is the one path off this page that is not the DOM, and the one
  // that ends up in a pull request. There is nothing to copy for a sealed key -
  // the console holds no plaintext - so the affordance is not offered at all,
  // rather than offered and copying the ciphertext.
  it('offers no copy affordance, while its unsealed neighbours do', async () => {
    const { markup } = await render('detail', 'sealed')

    expect(markup).not.toContain('copy api_key')
    expect(markup).toContain('copy log_level')
  })

  // An env:// reference is a name, not contents: it says which variable the
  // controlplane will read, which is the fact an operator needs and is not the
  // secret. Asserted so the redaction above cannot quietly grow into redacting
  // everything, which would take the page's usefulness with it.
  it('leaves an env reference readable, because a reference is not a secret', async () => {
    const { text } = await render('detail', 'sealed')

    expect(text).toContain('env://APP_TOKEN')
    expect(text).toContain('from env')
  })
})

describe('the values list when the fleet is down', () => {
  // An override only counts on an agent both sets match, so without the fleet
  // every set reports none. The column must say it does not know rather than
  // draw the dash it uses for "nothing here is overridden".
  it('reports overrides as unknown rather than as none', async () => {
    const { text } = await render('list', 'fleet-failed')

    expect(text).toContain('which of these keys are overridden is unknown')
    expect(text).not.toContain('none overridden')
  })

  it('reports none overridden once the fleet has answered', async () => {
    const { text } = await render('list', 'sealed')

    expect(text).not.toContain('which of these keys are overridden is unknown')
  })
})

describe('the value detail page', () => {
  // The three page-level readings of §1. They are not softer versions of each
  // other: "not found" is a claim that the repo no longer declares this set,
  // and only a controlplane that answered is entitled to make it.
  it('says the request failed, and never that the repo dropped the value', async () => {
    const { text } = await render('detail', 'failed')

    expect(text).toContain('could not load this value')
    expect(text).toContain('the request to the controlplane failed')
    expect(text).not.toContain('value not found')
    expect(text).not.toContain('removed from the git source')
  })

  // And the other half: the controlplane answered, and answered that there is no
  // such set. Here the git-source hint is the right one - konfig.hcl is the only
  // source of truth, nothing can be written over the API or from the console, so
  // a value that is gone is a value the repo no longer declares.
  it('names the git source when the controlplane answered that it is gone', async () => {
    const { text } = await render('detail', 'gone')

    expect(text).toContain('value not found')
    expect(text).toContain('removed from the git source')
    expect(text).not.toContain('could not load this value')
  })

  // Neither dead end may be reached while the answer is in flight, and the
  // loading page keeps the way out: a page that swaps its whole self for a
  // skeleton takes the back link with it, and an operator watching a slow
  // controlplane then cannot leave.
  it('reads as loading while the request is in flight, and keeps the back link', async () => {
    const { text } = await render('detail', 'loading')

    expect(text).toContain('loading value')
    expect(text).toContain('values')
    expect(text).not.toContain('value not found')
    expect(text).not.toContain('could not load this value')
  })

  it('offers a way back from either dead end', async () => {
    expect((await render('detail', 'failed')).text).toContain('back to values')
    expect((await render('detail', 'gone')).text).toContain('back to values')
  })

  // Pairwise, because "the wrong sentence is absent" is the weaker half of the
  // promise: four readings that are all the same page would satisfy every
  // assertion above.
  it('renders four distinguishable readings', async () => {
    const bodies = Object.entries({
      loading: (await render('detail', 'loading')).text,
      failed: (await render('detail', 'failed')).text,
      gone: (await render('detail', 'gone')).text,
      loaded: (await render('detail', 'sealed')).text,
    })

    for (const [name, body] of bodies)
      for (const [other, otherBody] of bodies) if (name !== other) expect(body).not.toBe(otherBody)
  })

  // The fleet is a second query, and the panel that depends on it has three
  // readings of its own. All three used to be the same quiet card: a failed
  // fleet read as "no agent matches this selector", which is a statement about
  // the operator's selector rather than about the controlplane.
  it('separates a failed fleet from a selector that matches nothing', async () => {
    const failed = await render('detail', 'fleet-failed')
    const loaded = await render('detail', 'sealed')

    expect(failed.text).toContain('fleet unavailable')
    expect(failed.text).not.toContain('no agent matches this selector')
    // The set itself is still on the page: the fleet being down is not a reason
    // to hide config that loaded fine.
    expect(failed.text).toContain('app-secrets')
    expect(failed.text).toContain('api_key')

    // And the healthy page makes no such claim.
    expect(loaded.text).not.toContain('fleet unavailable')
    expect(loaded.text).toContain('web-01')
  })
})

// The no-matches reading, pinned at the props the page hands ListBody rather
// than by typing into the page: there is no DOM in this test run and the search
// text is local state, so there is no way to drive the box from here. What is
// worth pinning is the contract - a filter that excluded everything must not
// render the first-run panel, because an operator who searched and saw "no
// values yet" reads it as an empty repo and goes looking for a sync problem
// that does not exist.
describe('the values list when a search excludes everything', () => {
  function renderBody(filtered: boolean) {
    return renderToStaticMarkup(
      <Table>
        <TableHeader />
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={0}
          filtered={filtered}
          colSpan={8}
          subject="values"
          empty={{
            icon: Braces,
            title: 'no values yet',
            hint: "declare values in your config repo's konfig.hcl; the controlplane syncs them here.",
          }}
        />
      </Table>,
    ).replace(/<[^>]+>/g, ' ')
  }

  it('says no values match the search, and not that there are none', () => {
    expect(renderBody(true)).toContain('no values match your search')
    expect(renderBody(true)).not.toContain('no values yet')
  })

  it('still offers the first-run panel when nothing is being filtered', () => {
    expect(renderBody(false)).toContain('no values yet')
    expect(renderBody(false)).not.toContain('match your search')
  })
})
