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

import { Layout } from './views/Layout'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { reactorKeys } from '@/features/reactors/queries'
import { scheduleKeys } from '@/features/schedules/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The automation hub puts a count on each of its three nav cards, and a count is
// a claim. "reactors 0" says this organisation has declared none - which is a
// perfectly good thing for the page to say, and a lie when the read failed or
// has not landed. The page it leads to would then correctly report the failure,
// so the console contradicts itself across one click.
//
// An em dash is the only value that says "we could not ask" without saying
// anything about what is there. These tests pin that the dash appears in exactly
// the two states that earn it and never crowds out a real number.

// Without this a seeded failure renders as pending, because React Query
// optimistically resets a failed query when an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const DASH = '—'

type Answer = 'failed' | 'loading' | unknown[]

const list = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `x-${i}`, name: `x-${i}` }))

async function render(
  reactors: Answer,
  orchestrations: Answer,
  schedules: Answer,
  path = '/automation',
): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  for (const [key, answer] of [
    [reactorKeys.all, reactors],
    [orchestrationKeys.all, orchestrations],
    [scheduleKeys.all, schedules],
  ] as const) {
    if (answer === 'loading') continue
    if (answer === 'failed') {
      await client.prefetchQuery({
        queryKey: key,
        queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
      })
    } else {
      client.setQueryData(key, answer)
    }
  }

  const rootRoute = createRootRoute()
  const hub = createRoute({
    getParentRoute: () => rootRoute,
    path: '/automation',
    component: Layout,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      hub.addChildren([
        createRoute({ getParentRoute: () => hub, path: '/' }),
        createRoute({ getParentRoute: () => hub, path: 'orchestrations' }),
        createRoute({ getParentRoute: () => hub, path: 'schedules' }),
      ]),
      createRoute({ getParentRoute: () => rootRoute, path: '/events' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/orchestration-runs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/documentation' }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A thrown render is an empty string inside the router's boundary, and an
  // empty string has no zeroes in it either.
  expect(markup.length).toBeGreaterThan(1000)
  return markup
}

// The nav is one <ul>, and each count sits at the end of its card's first row.
// Reading the counts out of that block rather than out of the whole page keeps
// the assertions away from every other number the hub renders - the cron in a
// hint, the docs link, the runs button.
function nav(markup: string): string {
  return markup.slice(markup.indexOf('automation sections'), markup.indexOf('</nav>'))
}

function navCounts(markup: string): Record<string, string> {
  const text = nav(markup)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&mdash;/g, DASH)
    .replace(/\s+/g, ' ')

  const counts: Record<string, string> = {}
  for (const label of ['reactors', 'orchestrations', 'schedules']) {
    const at = text.indexOf(label)
    if (at === -1) continue
    counts[label] = text
      .slice(at + label.length)
      .trim()
      .split(' ')[0]
  }
  return counts
}

describe('the automation nav counts', () => {
  it('are an em dash while the three reads are still in flight', async () => {
    const counts = navCounts(await render('loading', 'loading', 'loading'))

    expect(counts).toEqual({ reactors: DASH, orchestrations: DASH, schedules: DASH })
    expect(Object.values(counts)).not.toContain('0')
  })

  // The assertion that matters, and the one a dash rendered unconditionally
  // would also satisfy - which is why the real counts are pinned below.
  it('are an em dash when the reads failed', async () => {
    const counts = navCounts(await render('failed', 'failed', 'failed'))

    expect(counts).toEqual({ reactors: DASH, orchestrations: DASH, schedules: DASH })
    expect(Object.values(counts)).not.toContain('0')
  })

  it('are the real counts once the controlplane answers', async () => {
    const counts = navCounts(await render(list(3), list(1), list(7)))

    expect(counts).toEqual({ reactors: '3', orchestrations: '1', schedules: '7' })
  })

  // A genuine zero is a real answer and must survive: an organisation that has
  // declared no schedules should be told so, not shown a dash that reads as a
  // broken console.
  it('are a zero when the controlplane answers that there are none', async () => {
    const counts = navCounts(await render([], [], []))

    expect(counts).toEqual({ reactors: '0', orchestrations: '0', schedules: '0' })
  })

  // Each card reads its own query, so one section failing must not take the
  // other two's numbers down with it - and must not borrow theirs either.
  it('fail one at a time', async () => {
    const counts = navCounts(await render('failed', list(2), []))

    expect(counts).toEqual({ reactors: DASH, orchestrations: '2', schedules: '0' })
  })

  // The dash is deliberately the same glyph for both non-answers: neither is a
  // number, and inventing two glyphs for "not a number" would be noise on a
  // nav. What must not be the same is what the card *says*. An em dash
  // announces as silence, so with only the glyph a screen-reader user met both
  // states as a section with no count beside it at all - the same reading as a
  // card that has no count to show, which is the §1 collapse this whole file is
  // about, one layer down where an eye cannot catch it.
  it('say which kind of not-knowing each dash stands for', async () => {
    const pending = nav(await render('loading', 'loading', 'loading'))
    const failed = nav(await render('failed', 'failed', 'failed'))

    expect(pending).toContain('counting reactors')
    expect(pending).toContain('aria-busy="true"')

    expect(failed).toContain('reactors count unavailable')
    // aria-busy belongs to the read that is still in flight. A failed read is
    // finished, and a nav that stays busy forever is a nav that never resolves.
    expect(failed).not.toContain('aria-busy')

    expect(pending).not.toBe(failed)
  })

  // ...and the third reading says neither of those sentences, including at
  // zero. A count of 0 is the controlplane's own answer and is rendered as the
  // number it is, not as a hedge.
  it('say neither of those things once the count is a real number', async () => {
    const answered = nav(await render([], list(2), list(7)))

    expect(answered).not.toContain('counting')
    expect(answered).not.toContain('count unavailable')
    expect(answered).not.toContain('aria-busy')
  })

  // Partial failure is the normal case on this page - three independent reads -
  // so a section the controlplane could not answer for must not describe its
  // siblings, and must not be described by them.
  it('keep one section’s failure out of the other two', async () => {
    const markup = nav(await render('failed', list(2), []))

    expect(markup).toContain('reactors count unavailable')
    expect(markup).not.toContain('orchestrations count unavailable')
    expect(markup).not.toContain('schedules count unavailable')
    // Nothing is in flight in this render, so nothing may claim to be.
    expect(markup).not.toContain('counting')
    expect(markup).not.toContain('aria-busy')
  })

  // The mixed case the other way round: one read still in flight beside two
  // that have landed. The hub keeps rendering both of the answers it has.
  it('keep one section’s pending read out of the other two', async () => {
    const markup = nav(await render('loading', list(2), []))

    expect(markup).toContain('counting reactors')
    expect(markup).not.toContain('counting orchestrations')
    expect(markup).not.toContain('counting schedules')
    expect(navCounts(await render('loading', list(2), []))).toEqual({
      reactors: DASH,
      orchestrations: '2',
      schedules: '0',
    })
  })
})

// Which section is open decides both the highlighted card and the mechanism
// explained below the nav: one derivation, not two. Reactors are the index
// route, so they are the fallback rather than a prefix match - and a fallback
// that matched by prefix would leave /automation/schedules highlighting reactors
// while the panel underneath explained schedules.
describe('the open automation section', () => {
  it.each([
    ['/automation', '/automation', 'a reactor is a standing rule'],
    [
      '/automation/orchestrations',
      '/automation/orchestrations',
      'an orchestration is what a single fan-out cannot express',
    ],
    [
      '/automation/schedules',
      '/automation/schedules',
      'a schedule is the clock half of automation',
    ],
  ])('explains %s below the nav that leads to it', async (path, href, explanation) => {
    const markup = await render([], [], [], path)

    // The card for this section is the one marked current...
    expect(markup).toMatch(
      new RegExp(
        `<a[^>]*aria-current="page"[^>]*href="${href}"|href="${href}"[^>]*aria-current="page"`,
      ),
    )

    // ...and the panel below the nav explains that same section, which is the
    // whole point of deriving both from one answer rather than two.
    expect(markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain(explanation)
  })

  // A nav can only have one current page, and this one used to claim two.
  //
  // The layout computes `current` from the pathname, but passing
  // `aria-current={undefined}` suppressed nothing: TanStack's Link sets
  // aria-current="page" of its own accord whenever its target is active, and
  // matching is prefix-based, so `/automation` counted as active on every route
  // beneath it. On /automation/orchestrations the reactors card and the
  // orchestrations card both carried it, and a screen reader was told the nav
  // had two current pages while the visible highlight - which came from the
  // layout's own answer - sat on one. A bug with no visual symptom, which is
  // why it needs a test rather than an eye.
  it('marks exactly one card as the current page', async () => {
    for (const path of ['/automation', '/automation/orchestrations', '/automation/schedules']) {
      const markup = await render([], [], [], path)

      expect(markup.match(/aria-current="page"/g) ?? []).toHaveLength(1)
    }
  })
})
