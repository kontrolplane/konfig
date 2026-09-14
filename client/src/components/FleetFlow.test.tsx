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

import { FleetFlow, type FleetSubject } from './FleetFlow'

// The runtime path as five readings of one chain, and the five are the point: a
// job, a run and an event are three pages that describe steps of the same thing,
// so the failure worth catching is two of them resolving to the same panel and
// quietly teaching that they are the same step.

const subjects: FleetSubject[] = ['agents', 'patch', 'jobs', 'runs', 'events']

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const paths = [
    '/',
    '/agents',
    '/profiles',
    '/events',
    '/jobs',
    '/automation',
    '/automation/schedules',
    '/automation/orchestrations',
    '/documentation',
  ]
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

describe('FleetFlow', () => {
  it('gives every subject a named, ordered text path', async () => {
    for (const subject of subjects) {
      const html = await routed(<FleetFlow subject={subject} />)

      // These are the longest chains in the console, and the arrows between
      // their stages are aria-hidden, so the ordered list and its name are the
      // entire reading for anyone not looking at the picture.
      expect(html).toContain('role="list"')
      expect(html).toMatch(/aria-label="how [^"]+"/)
      // Counted on the closing tag: lucide's icons are made of `<line>`
      // elements, so `<li` matches the svg internals too and every chain looked
      // like it had twice the stages it has.
      expect(html.split('</li>').length - 1).toBe(4)
      expect(html.split('aria-current="step"').length - 1).toBe(1)
    }
  })

  it('reads differently for each of the five pages', async () => {
    const readings = await Promise.all(
      subjects.map(async (subject) => text(await routed(<FleetFlow subject={subject} />))),
    )

    // Distinct, not merely non-empty: a job's panel appearing above the runs list
    // is a wrong answer that looks exactly like a right one.
    expect(new Set(readings).size).toBe(subjects.length)
    expect(readings[0]).toContain('an agent enrols once')
    expect(readings[1]).toContain('this page reads facts the agent already reports')
    expect(readings[2]).toContain('a job is one fan-out and its results')
    expect(readings[3]).toContain('a run is one execution of an orchestration')
    expect(readings[4]).toContain('the stream is the fleet talking')
  })

  it('sends each page to its own documentation section', async () => {
    const anchors = await Promise.all(
      subjects.map(async (subject) => {
        const html = await routed(<FleetFlow subject={subject} />)
        return /href="\/documentation#([^"]+)"/.exec(html)?.[1]
      }),
    )

    // Unlike the configuration objects, which share "targeting", each of these
    // has a section of its own - so every one of the five has to have an anchor,
    // and no two of them the same.
    expect(anchors.every(Boolean)).toBe(true)
    expect(new Set(anchors).size).toBe(subjects.length)
  })

  it('links the neighbouring objects as anchors with the console focus ring', async () => {
    const html = await routed(<FleetFlow subject="events" />)

    // Every linked stage is a real anchor and its own single tab stop, with the
    // one focus treatment - never a div with an onClick.
    expect(html).toContain('href="/agents"')
    expect(html).toContain('href="/automation"')
    expect(html).toContain('focus-ring')
    expect(html).not.toContain('onclick')
    // And the caption's inline links use the shared utility rather than the
    // triple that `prose-link` was created to stop being re-typed.
    expect(html).toContain('prose-link')
    expect(html).not.toContain('underline-offset-4')
  })

  it('draws the mechanism without reading the fleet', async () => {
    // No QueryClientProvider on purpose, and no agent counts anywhere in the
    // chain. The name invites a live number, and a diagram is the one surface
    // that cannot show a pending or a failed read: "0 agents" drawn after a
    // failed fetch is a confident lie sitting above a list that at least knows
    // it is broken. If a query is ever wired in here, this render throws for
    // want of a client and the empty-markup guard in `routed` fails.
    const html = await routed(<FleetFlow subject="agents" />)

    expect(text(html)).toContain('an agent enrols once')
    expect(text(html)).not.toMatch(/\b\d+ agents?\b/)
  })
})
