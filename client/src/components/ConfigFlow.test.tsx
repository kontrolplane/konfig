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

import { ConfigFlow, type ConfigSubject } from './ConfigFlow'

// The configuration model as three readings of one chain. The thing worth
// pinning is that they are three: the component is a lookup in a record, so a
// subject added without its own caption, or two subjects pointed at the same
// entry, renders a plausible panel that teaches the wrong model - and a diagram
// is the one surface where nothing else on the page contradicts it.

const subjects: ConfigSubject[] = ['profiles', 'values', 'modules']

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const paths = ['/', '/agents', '/profiles', '/values', '/modules', '/documentation']
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      paths.map((path) => createRoute({ getParentRoute: () => rootRoute, path })),
    ),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  // A thrown render becomes an empty string at the router boundary, which would
  // satisfy every assertion phrased as an absence below.
  expect(markup).not.toBe('')
  return markup
}

describe('ConfigFlow', () => {
  it('gives every subject a named, ordered text path', async () => {
    for (const subject of subjects) {
      const html = await routed(<ConfigFlow subject={subject} />)

      // The picture is carrying the information here, so the list, its name and
      // its four stages are the whole reading for anyone not looking at it.
      expect(html).toContain('role="list"')
      expect(html).toMatch(/aria-label="how a [^"]+"/)
      // Counted on the closing tag: lucide's icons are made of `<line>`
      // elements, so `<li` matches the svg internals too and every chain looked
      // like it had twice the stages it has.
      expect(html.split('</li>').length - 1).toBe(4)
    }
  })

  it('marks exactly one stage as the object the page is about', async () => {
    for (const subject of subjects) {
      const html = await routed(<ConfigFlow subject={subject} />)

      // Not two, and not none: the subject chip is the page's own object, and it
      // was previously distinguishable only by border and fill.
      expect(html.split('aria-current="step"').length - 1).toBe(1)
    }
  })

  it('reads differently for each of the three objects', async () => {
    const readings = await Promise.all(
      subjects.map(async (subject) => text(await routed(<ConfigFlow subject={subject} />))),
    )

    // Distinct, not merely non-empty. Two subjects resolving to one record entry
    // is the failure this catches, and it cannot be caught by asserting that a
    // string is present.
    expect(new Set(readings).size).toBe(subjects.length)
    expect(readings[0]).toContain('a profile is a config document plus a selector')
    expect(readings[1]).toContain('a value set is targeted exactly like a profile')
    expect(readings[2]).toContain('a module is config written once and reused')
  })

  it('sends all three to the one section that documents targeting', async () => {
    for (const subject of subjects) {
      const html = await routed(<ConfigFlow subject={subject} />)

      // Selectors and priority are what these three share, so they share the
      // anchor - passed once by ConfigFlow rather than repeated per chain.
      expect(html).toContain('href="/documentation#targeting"')
    }
  })

  it('links the neighbouring objects as anchors, once each', async () => {
    const html = await routed(<ConfigFlow subject="profiles" />)

    // The chain is where an operator first meets the object next to the one they
    // came for, so a linked stage is a real anchor and not a clickable div - and
    // the caption's inline links go through prose-link, not a re-typed triple.
    expect(html).toContain('href="/agents"')
    expect(html).toContain('prose-link')
    expect(html).not.toContain('underline-offset-4')
    expect(html).not.toContain('onclick')
  })

  it('draws the model without reading anything', async () => {
    // No QueryClientProvider here on purpose. The chain is the configuration
    // model, not a measurement: if a live count is ever wired into a stage, this
    // render throws for want of a client and the empty-markup guard in `routed`
    // fails the test. A diagram has no way to show a pending or failed read, so
    // the five states have to stay out of it rather than be got wrong in it.
    const html = await routed(<ConfigFlow subject="values" />)

    expect(text(html)).toContain('a value set is targeted exactly like a profile')
  })
})
