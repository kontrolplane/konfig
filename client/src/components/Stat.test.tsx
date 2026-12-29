import { describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { Server } from 'lucide-react'

import { Stat, StatBand } from './Stat'

// A stat tile is the densest data surface in the console: the dashboard band is
// the first thing an operator reads, and the number in it is the one they act
// on. Almost everything asserted here is about the three readings a tile can
// give - a count, "still asking", and "could not ask" - because collapsing any
// two of them is the console vouching for a fleet it never heard from.
//
// A query whose fetch failed has `data === undefined`, so a page counting
// `(data ?? []).length` hands this component a well-formed `0`. Zero of
// something bad is the shape of good news, which is why the error reading has
// to be distinguishable from a real zero rather than merely absent.

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const tile = (props: Partial<Parameters<typeof Stat>[0]> = {}) =>
  renderToStaticMarkup(
    <Stat label="agents" value={12} icon={<Server className="size-4" />} {...props} />,
  )

// `to` renders a Link, which needs a router above it.
async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  // A thrown render is swallowed by the router's boundary and becomes an empty
  // string, which would make every assertion below pass against nothing.
  expect(markup).not.toBe('')
  return markup
}

describe('Stat', () => {
  it('renders the caption and the reading', () => {
    const body = text(tile())
    expect(body).toContain('agents')
    expect(body).toContain('12')
  })

  // The caption goes through labelClass rather than a hand-written
  // `text-2xs font-medium uppercase`: fifteen places wrote that out by hand and
  // three variants of it ended up in the app at once.
  it('sets the caption in the shared label style', () => {
    expect(tile()).toContain('font-mono text-2xs font-medium')
  })

  // These pages poll every 5-10s. Proportional digits reflow the number under
  // the reader's eye on every tick, and the sub line counts things too.
  it('sets every number in tabular figures', () => {
    const markup = tile({ sub: '8 waiting in total' })
    expect(markup.match(/tabular-nums/g)?.length).toBe(2)
  })

  // index.css lowercases by [data-slot], so a tile nested inside a card or
  // dialog title would recase whatever it was handed. The value is not our
  // copy - it is a count, a unit off the facts ("1.5 GiB"), a hostname - and
  // lowercasing it misreports what the console was told.
  it('marks the value verbatim so chrome cannot recase it', () => {
    expect(tile({ value: '1.5 GiB' })).toContain('data-verbatim')
    expect(text(tile({ value: '1.5 GiB' }))).toContain('1.5 GiB')
  })

  // The icon says nothing the caption beside it does not. Announced, it is an
  // unlabelled graphic between a label and a number.
  it('keeps the icon out of the accessibility tree', () => {
    expect(tile()).toContain('aria-hidden')
  })

  describe('pending', () => {
    it('stands a skeleton in for the value rather than showing a number', () => {
      const markup = tile({ loading: true })
      expect(markup).toContain('data-slot="skeleton"')
      expect(text(markup)).not.toContain('12')
    })

    // aria-busy on the container whose content is being swapped, so the swap is
    // announced once rather than the grey bar being read out as content.
    it('marks the cell busy', () => {
      expect(tile({ loading: true })).toContain('aria-busy="true"')
      expect(tile()).not.toContain('aria-busy="true"')
    })

    // ui/skeleton carries aria-hidden itself; asserted here because it is this
    // component that relies on it instead of announcing per cell.
    it('hides the skeleton from assistive technology', () => {
      expect(/<div data-slot="skeleton" aria-hidden/.test(tile({ loading: true }))).toBe(true)
    })

    // A skeleton that is not the height of the text it replaces is a band that
    // jumps when the poll lands, and on a band of links that is a click landing
    // on the wrong page. text-2xl is a 2rem line box and text-xl is 1.75rem.
    it('matches the skeleton to the value height at each size', () => {
      expect(tile({ loading: true })).toContain('h-8')
      expect(tile({ loading: true, size: 'compact' })).toContain('h-7')
    })

    // `alert` paints the number destructive to say "this count is bad". A
    // skeleton is not a count, so a red bar would be an alarm about a number
    // nobody has yet.
    it('does not raise an alarm about a number that has not arrived', () => {
      expect(tile({ loading: true, alert: true })).not.toContain('text-destructive')
    })
  })

  describe('error', () => {
    // The reading the patch page hand-rolls today through a local `stat()`
    // helper that maps every value to an em dash. Same sighted answer, with the
    // word attached.
    it('reads as not-told rather than as a number', () => {
      const body = text(tile({ error: true }))
      expect(body).not.toContain('12')
      expect(body).toContain('—')
    })

    // A dash and a muted colour are a glyph and a hue. Colour is never the only
    // carrier of meaning, and read aloud a bare dash is indistinguishable from
    // a value that is legitimately absent.
    it('says so in words for assistive technology', () => {
      expect(tile({ error: true })).toContain('sr-only')
      expect(text(tile({ error: true }))).toContain('unavailable')
    })

    // The whole point. `0` is a claim about the fleet; this is the absence of
    // one, and the two must never render the same.
    it('is distinguishable from a real zero', () => {
      const failed = text(tile({ error: true, value: 0 }))
      const zero = text(tile({ value: 0 }))
      expect(failed).not.toBe(zero)
      expect(zero).toContain('0')
      expect(failed).not.toContain('0')
    })

    // And from a first load still in flight: "could not ask" sends an operator
    // to the controlplane, "still asking" sends them nowhere.
    it('is distinguishable from pending', () => {
      expect(tile({ error: true })).not.toContain('data-slot="skeleton"')
      expect(text(tile({ loading: true }))).not.toContain('unavailable')
      expect(text(tile({ error: true }))).not.toBe(text(tile({ loading: true })))
    })

    // pending wins, the order §1 of the console standard sets. The two flags are
    // mutually exclusive in TanStack Query v5, so this only fires when a stale
    // `isError` from a previous key is still set over a first load.
    it('yields to pending when a call site passes both', () => {
      expect(tile({ error: true, loading: true })).toContain('data-slot="skeleton"')
    })

    it('does not raise an alarm about a number it could not read', () => {
      expect(tile({ error: true, alert: true })).not.toContain('text-destructive')
    })

    // Existing call sites must keep their behaviour: the prop defaults off, so a
    // tile that says nothing about errors renders exactly the value it is given.
    it('is off unless asked for', () => {
      expect(text(tile())).toContain('12')
      expect(text(tile())).not.toContain('unavailable')
    })
  })

  describe('alert', () => {
    it('paints a resolved bad number destructive', () => {
      expect(tile({ alert: true })).toContain('text-destructive')
      expect(tile()).not.toContain('text-destructive')
    })
  })

  // The band is a fixed grid (grid-cols-2 sm:grid-cols-4) inside a card that
  // clips. A grid item floors at its content width unless told otherwise, so
  // without min-w-0 a nine-digit count pushes the whole band past its card and
  // whichever cell is last loses the part the operator needed. This is the most
  // common bug in this codebase's history.
  describe('long content', () => {
    it('gives the grid item a floor of zero and truncates inside it', () => {
      const markup = tile({
        label: 'hosts that have never reported a converge commit',
        value: 987654321,
      })
      expect(markup).toContain('min-w-0')
      expect(markup.match(/truncate/g)?.length).toBe(2)
    })

    it('keeps the caption from pushing the icon out of the cell', () => {
      const markup = tile({ label: 'hosts that have never reported a converge commit' })
      expect(/class="[^"]*min-w-0 truncate"/.test(markup)).toBe(true)
      // The icon is the one thing in the row that must not shrink; it is the
      // alert's second carrier.
      expect(markup).toContain('shrink-0')
    })

    it('survives a nine-digit count without widening its band', async () => {
      const markup = await routed(
        <StatBand cols="grid-cols-2 sm:grid-cols-4">
          <Stat
            label="packages"
            value={987654321}
            icon={<Server className="size-4" />}
            to="/agents"
          />
        </StatBand>,
      )
      expect(text(markup)).toContain('987654321')
      // The Link is the grid item when `to` is set, so it needs the floor too.
      expect(/<a[^>]*class="[^"]*min-w-0/.test(markup)).toBe(true)
    })
  })

  describe('to', () => {
    // A tile that counts twelve failed agents and links to an unfiltered list of
    // a thousand makes the reader do the filtering again by hand.
    it('carries its own number’s filter into the link', async () => {
      const markup = await routed(
        <Stat
          label="not reporting"
          value={3}
          icon={<Server className="size-4" />}
          to="/agents"
          search={{ status: ['offline', 'unreachable'] }}
        />,
      )
      // The query string only, not its encoding: the app's router owns the
      // stringifier (a memory router here uses the default JSON one), and
      // pinning that would make this a test of TanStack rather than of the tile.
      const href = /<a\b[^>]*\shref="([^"]*)"/.exec(markup)?.[1] ?? ''
      expect(href.startsWith('/agents?')).toBe(true)
      expect(decodeURIComponent(href)).toContain('offline')
      expect(decodeURIComponent(href)).toContain('unreachable')
    })

    it('renders no anchor at all without one', () => {
      expect(tile()).not.toContain('<a ')
    })

    // The tile sits edge to edge inside an overflow-hidden card, so an outset
    // ring is clipped; and the ring is a box-shadow, painted under its own
    // element's children - so the surface has to be on the link, not on the
    // div inside it, or the ring is drawn and then covered.
    it('gives a linked tile a visible inset focus ring', async () => {
      const markup = await routed(
        <Stat label="agents" value={12} icon={<Server className="size-4" />} to="/agents" />,
      )
      const anchor = /<a[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? ''
      expect(anchor).toContain('focus-ring-inset')
      expect(anchor).toContain('bg-card')
      expect(/<a[^>]*>\s*<div[^>]*class="[^"]*bg-card/.test(markup)).toBe(false)
    })

    it('keeps the surface on the cell when there is no link', () => {
      expect(tile()).toContain('bg-card')
    })
  })
})
