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

import { Flow, FlowChainPanel, FlowPanel, type FlowStage } from './Flow'

// The strip wraps: four stages with hints do not fit a narrow window, and the
// fleet chains are the longest ones in the console. Where the arrow sits in the
// markup is what decides whether a wrapped line opens with a floating arrow or
// with its first stage, so it is worth pinning rather than rediscovering in a
// screenshot.
//
// The rest of this file is about the text path. A diagram is the one surface
// where the picture is genuinely carrying the information, so the parts that
// carry it for a screen reader - the list, its name, and which stage the page is
// about - are assertions rather than something to be checked by eye once.

const stages: FlowStage[] = [
  { label: 'a host enrols' },
  { label: 'agent', subject: true },
  { label: 'tasks and events' },
]

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// Every path a Flow stage or a FlowPanel links to, so Link has a route tree to
// resolve against. A Link to a path the router does not know still renders, so
// this is about the test exercising the same resolution the app does.
async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const paths = [
    '/',
    '/agents',
    '/profiles',
    '/values',
    '/modules',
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
  // The router boundary turns a thrown render into an empty string, which would
  // let every assertion below pass against nothing.
  expect(markup).not.toBe('')
  return markup
}

describe('Flow', () => {
  it('trails each stage with its arrow instead of leading the next one', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    const first = html.indexOf('a host enrols')
    const arrow = html.indexOf('lucide-arrow-right')
    const second = html.indexOf('agent')

    // Between the stage it points from and the one it points at: a leading arrow
    // wraps down with the stage after it and leaves the line it opens indented
    // by an arrow the previous line should have ended with.
    expect(arrow).toBeGreaterThan(first)
    expect(arrow).toBeLessThan(second)
  })

  it('draws one arrow fewer than it has stages', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // No trailing arrow off the end of the chain: the last stage is where it
    // stops, and an arrow after it points at nothing.
    expect(html.split('lucide-arrow-right').length - 1).toBe(stages.length - 1)
  })

  it('keeps the arrows out of the accessibility tree', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // The sequence is carried by the ordered list; the arrows are decoration.
    expect(html).toContain('<ol')
    expect(html.split('aria-hidden="true"').length - 1).toBeGreaterThanOrEqual(stages.length - 1)
  })

  it('keeps the list a list for Safari', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // Tailwind's preflight sets list-style:none on every ol, and Safari then
    // drops list semantics: without the explicit role the element carrying the
    // whole mechanism announces as a group of anonymous text on that browser.
    expect(html).toContain('role="list"')
  })

  it('names the chain when it is given a label', () => {
    const named = renderToStaticMarkup(<Flow stages={stages} label="how an agent enrols" />)
    const unnamed = renderToStaticMarkup(<Flow stages={stages} />)

    // Four chips announce as "list, 4 items" and nothing else. The label is the
    // only thing that says which of the console's nine diagrams this is.
    expect(named).toContain('aria-label="how an agent enrols"')
    expect(unnamed).not.toContain('aria-label')
  })

  it('marks the subject stage without relying on how it is painted', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // The subject was drawn with a stronger border and a deeper fill and nothing
    // else, so which of the four stages the page was describing did not survive
    // being read out. One stage is current, not all of them.
    expect(html.split('aria-current="step"').length - 1).toBe(1)
    const marked = html.indexOf('aria-current="step"')
    expect(marked).toBeLessThan(html.indexOf('tasks and events'))
    expect(marked).toBeGreaterThan(html.indexOf('a host enrols'))
  })

  it('stacks on a narrow window and never truncates a stage label', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // Below sm the chain is a column of full-width chips whose text wraps; from
    // sm up it is the strip, which wraps stages onto further lines.
    expect(html).toContain('flex-col')
    expect(html).toContain('sm:flex-row')

    // And the correction this test used to encode the wrong way round. It
    // asserted `sm:truncate`, on the reasoning that a wrapped strip still made
    // stages share a line so the longest text had to be cut. Rendered through
    // WebKit at a 400px container, that is exactly what it did: the first
    // stage's label read `age…` in place of "agent".
    //
    // `flex-wrap` moves a whole stage to the next line but does nothing to stop
    // one shrinking, and a `min-w-0` on the text wrapper removed the min-content
    // floor that would have forced the wrap - so the row shrank the chips and
    // truncate cut them. These labels are short nouns the console wrote, not
    // data: a label that cannot be read is worse than a chain that takes two
    // lines. So the label is nowrap and truncate may not come back.
    //
    // Asserted on `truncate` and not on `min-w-0`: the `li` and the chip keep
    // theirs, and should - it is the *text wrapper's* floor that had to go.
    expect(html).not.toContain('truncate')
    expect(html).toContain('whitespace-nowrap')
  })

  it('lets a long hint wrap rather than ellipsing it', () => {
    // The hint is the other half, and it needs its own fixture: `stages` above
    // carries no hints, so a `break-words` assertion against it passes or fails
    // on markup that is never rendered. This is the longest hint in the console,
    // and it is the one that used to end in an ellipsis.
    const html = renderToStaticMarkup(
      <Flow stages={[{ label: 'agent', hint: 'reports facts, converges on its own interval' }]} />,
    )

    // `wrap-anywhere`, not `break-words`: break-word only breaks where it
    // already can, so on a url it took the single hyphen it found and left a
    // first line still wider than the chip - the text painted past the chip's
    // own border. `anywhere` breaks at spaces first and splits a token only when
    // that token alone will not fit, so this prose hint is unaffected and a url
    // is contained.
    expect(html).toContain('wrap-anywhere')
    expect(html).not.toContain('truncate')
  })

  it('never lets the label shrink, so a long hint cannot squeeze it', () => {
    // The label's guarantee, and the reason it carries no `min-w-0` while the
    // hint does. With `wrap-anywhere` on the label instead, flex shrank the
    // label to its one-character floor rather than wrapping anything and
    // "agent" rendered as `age / nt` - the original bug, in a new place.
    const html = renderToStaticMarkup(
      <Flow stages={[{ label: 'agent', hint: 'reports facts, converges on its own interval' }]} />,
    )

    expect(html).toContain('whitespace-nowrap')
    // The floor lives on the label; only the hint may be squeezed.
    const label = html.slice(html.indexOf('whitespace-nowrap'))
    expect(label.slice(0, label.indexOf('agent'))).not.toContain('min-w-0')
  })

  it('renders a linked stage as an anchor with the console focus ring', async () => {
    const html = await routed(
      <Flow stages={[{ label: 'agent facts', to: '/agents' }, { label: 'profile' }]} />,
    )

    // A stage that leads somewhere is the keyboard path to it, so it is a real
    // anchor with the one focus treatment - never a div with an onClick, and
    // never a second tab stop wrapped around a first.
    expect(html).toContain('href="/agents"')
    expect(html).toContain('focus-ring')
    expect(html.split('<a ').length - 1).toBe(1)
    // And it says so without a mouse: the linked and unlinked chips are
    // otherwise identical, and the link's only tell used to be a hover colour.
    expect(html).toContain('lucide-arrow-up-right')
  })
})

describe('FlowPanel', () => {
  it('gives the caption a measure', async () => {
    const html = await routed(
      <FlowPanel stages={stages} label="a chain">
        <p>what the chain means.</p>
      </FlowPanel>,
    )

    // The panel is as wide as the console. Uncapped, the caption ran as one
    // 300-character line on a 2560px monitor, which components/Layout.tsx
    // already documented this panel as not doing.
    expect(html).toContain('max-w-3xl')
    expect(text(html)).toContain('what the chain means.')
  })

  it('links the documentation section through the shared prose-link', async () => {
    const html = await routed(
      <FlowPanel stages={stages} docs="targeting">
        <p>caption.</p>
      </FlowPanel>,
    )

    // prose-link exists because this anchor was typed out by hand fourteen
    // times; re-typing `underline underline-offset-4 hover:text-foreground` here
    // is how the fifteenth appears.
    expect(html).toContain('href="/documentation#targeting"')
    expect(html).toContain('prose-link')
    expect(html).not.toContain('underline-offset-4')
  })

  it('renders no caption block when it has no caption', () => {
    const html = renderToStaticMarkup(<FlowPanel stages={stages} />)

    // `children || docs` used to build the caption wrapper for a panel with only
    // a docs link in it, which put the link inside a paragraph's leading.
    expect(html).not.toContain('max-w-3xl')
  })
})

describe('FlowChainPanel', () => {
  const chain = {
    label: 'how a profile reaches an agent',
    stages,
    detail: 'a profile is a config document plus a selector.',
  }

  it('draws the chain, its name, its caption and its documentation anchor', async () => {
    const html = await routed(<FlowChainPanel chain={chain} docs="targeting" />)

    expect(html).toContain('aria-label="how a profile reaches an agent"')
    expect(text(html)).toContain('a profile is a config document plus a selector.')
    expect(html).toContain('href="/documentation#targeting"')
  })

  it("prefers the chain's own documentation anchor over the shared one", async () => {
    const html = await routed(
      <FlowChainPanel chain={{ ...chain, docs: 'statuses' }} docs="targeting" />,
    )

    // ConfigFlow's three objects share one section; FleetFlow's five each have
    // their own. Both go through this component, so which anchor wins has to be
    // the specific one.
    expect(html).toContain('href="/documentation#statuses"')
    expect(html).not.toContain('#targeting')
  })
})
