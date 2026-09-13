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

import {
  DetailCard,
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailError,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailSkeleton,
} from './Detail'

// The building blocks every config detail page shares. Three of them are here
// because of a specific bug they closed: DetailError, because every page used to
// branch on `!entity` alone and told an operator their agent "may have been
// deregistered" when the real answer was that the controlplane did not answer;
// DetailCard, because DetailRow emits dt/dd and there was no dl above them;
// and DetailPage's loading branch, because a Skeleton passed as `title` put a
// div inside an h1.

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/profiles' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  // The router boundary turns a thrown render into an empty string, which would
  // let every assertion below pass against nothing.
  expect(markup).not.toBe('')
  return markup
}

describe('DetailPage', () => {
  const page = (props: Partial<Parameters<typeof DetailPage>[0]> = {}) =>
    routed(
      <DetailPage backTo="/profiles" backLabel="profiles" title="web" {...props}>
        <p>body</p>
      </DetailPage>,
    )

  it('renders the back link, the title and the body', async () => {
    const markup = await page()

    expect(markup).toContain('<h1')
    expect(text(markup)).toContain('web')
    expect(text(markup)).toContain('profiles')
    expect(markup).toContain('<p>body</p>')
  })

  describe('while the entity loads', () => {
    // A Skeleton is a div, and a div inside an h1 is invalid - the heading is
    // phrasing content only. So the placeholder sits beside the heading rather
    // than inside it, and the h1 stays in the outline with a name.
    it('keeps a named h1 rather than putting a div inside one', async () => {
      const markup = await page({ loading: true })

      expect(markup).toContain('<h1 class="sr-only">loading</h1>')
      expect(markup).not.toMatch(/<h1[^>]*>\s*<div/)
      expect(markup).toContain('data-slot="skeleton"')
    })

    // The point of loading in place rather than swapping the page for a
    // skeleton: the chrome stays put, so nothing shifts when the data lands.
    it('keeps the chrome and the body on screen', async () => {
      const markup = await page({ loading: true })

      expect(text(markup)).toContain('profiles')
      expect(markup).toContain('<p>body</p>')
    })
  })

  describe('the meta strip', () => {
    it('renders the facts it was given', async () => {
      const markup = await page({ meta: ['linux', 'arm64'] })

      expect(text(markup)).toContain('linux')
      expect(text(markup)).toContain('arm64')
    })

    // Call sites build this array with `&&`, so falsy entries are the normal
    // case rather than an error. Rendering them would put a stray separator dot
    // in the strip with nothing on either side of it.
    it('drops falsy entries instead of rendering empty separators', async () => {
      const markup = await page({ meta: [null, 'linux', undefined, false, ''] })

      expect(text(markup)).toContain('linux')
      // One surviving fact means no separators: a dot here would be punctuation
      // between a fact and nothing.
      expect(markup.split('·').length - 1).toBe(0)
    })

    it('separates the facts it does render', async () => {
      const markup = await page({ meta: ['linux', false, 'arm64', null, 'v1.2.0'] })

      expect(markup.split('·').length - 1).toBe(2)
    })

    // The dot is punctuation between facts, not content: read aloud it
    // interrupts the strip with a "middle dot" per fact.
    it('hides the separators from assistive technology', async () => {
      const markup = await page({ meta: ['linux', 'arm64'] })

      expect(markup).toMatch(/aria-hidden[^>]*>·/)
    })

    it('renders no strip at all when there are no facts', async () => {
      const markup = await page({ meta: [false, null] })

      expect(markup).not.toContain('·')
    })
  })

  it('renders badges and actions in the title row', async () => {
    const markup = await page({
      badges: <span>online</span>,
      actions: <button>converge</button>,
    })

    expect(text(markup)).toContain('online')
    expect(text(markup)).toContain('converge')
  })
})

// The two states a detail page can be in when it has no entity to show. They are
// different answers - one about the controlplane, one about the git source - and
// pages that only branched on `!entity` gave the second answer for both.
describe('DetailError versus DetailNotFound', () => {
  it('sends the operator to the controlplane when the fetch failed', () => {
    const body = text(renderToStaticMarkup(<DetailError />))

    expect(body).toContain('controlplane')
    expect(body).toContain('unreachable')
    // Emphatically not the missing-entity story.
    expect(body).not.toContain('removed')
    expect(body).not.toContain('git source')
  })

  it('lets a page say what could not be loaded', () => {
    expect(
      text(renderToStaticMarkup(<DetailError>could not load this agent</DetailError>)),
    ).toContain('could not load this agent')
  })

  it('has a sensible default for a page that does not', () => {
    expect(text(renderToStaticMarkup(<DetailError />))).toContain('could not load this page')
  })

  // Without a way back this card was one prop short of usable, so seven detail
  // pages rebuilt it by hand and the copy drifted into five wordings of the same
  // sentence. The link is the same pair DetailNotFound takes.
  describe('the way back', () => {
    it('offers one when the page gives it a destination', async () => {
      const markup = await routed(
        <DetailError backTo="/profiles" backLabel="profiles">
          this profile could not be loaded
        </DetailError>,
      )
      const body = text(markup)

      expect(body).toContain('this profile could not be loaded')
      expect(body).toContain('controlplane')
      expect(body).toContain('back to profiles')
      expect(markup).toContain('<a')
    })

    // The six hand-rolled copies each wrote the link as
    // `underline underline-offset-4`, re-typing the utility that exists so a
    // link in a sentence has one appearance.
    it('renders the link through the prose-link utility', async () => {
      expect(
        await routed(
          <DetailError backTo="/profiles" backLabel="profiles">
            x
          </DetailError>,
        ),
      ).toContain('prose-link')
    })

    // A page inside another page's chrome (the agent tabs) already has a back
    // link above it, so the card does not grow a second one.
    it('renders no link at all for a page that does not want one', () => {
      const markup = renderToStaticMarkup(<DetailError>could not load this agent</DetailError>)

      expect(markup).not.toContain('<a')
      expect(text(markup)).not.toContain('back to')
    })
  })

  describe('DetailNotFound', () => {
    it('explains the git source and offers the way back', async () => {
      const markup = await routed(
        <DetailNotFound backTo="/profiles" backLabel="profiles">
          this profile does not exist
        </DetailNotFound>,
      )
      const body = text(markup)

      expect(body).toContain('this profile does not exist')
      expect(body).toContain('removed from the git source')
      expect(body).toContain('back to profiles')
      expect(markup).toContain('<a')
    })

    // The default is true of a profile, a value and a module, and emphatically
    // not of an agent - which goes missing by being deregistered. Telling an
    // operator to go look at their repo sends them to the wrong place, which is
    // why the hint is a prop at all.
    it('lets a page that is not config replace the reason', async () => {
      const body = text(
        await routed(
          <DetailNotFound
            backTo="/profiles"
            backLabel="agents"
            hint="it may have been deregistered."
          >
            this agent is not enrolled
          </DetailNotFound>,
        ),
      )

      expect(body).toContain('it may have been deregistered.')
      expect(body).not.toContain('git source')
    })

    it('does not blame the controlplane for an entity that is simply gone', async () => {
      const body = text(
        await routed(
          <DetailNotFound backTo="/profiles" backLabel="profiles">
            gone
          </DetailNotFound>,
        ),
      )

      expect(body).not.toContain('controlplane')
    })
  })
})

describe('DetailCard and DetailRow', () => {
  // dt and dd are only valid with a dl ancestor. Without one, every detail page
  // in the console rendered orphaned definition terms, so the label/value
  // pairing that is the entire point of these cards was invisible to assistive
  // tech.
  it('wraps its rows in the dl their dt/dd require', () => {
    const markup = renderToStaticMarkup(
      <DetailCard>
        <DetailRow label="os">linux</DetailRow>
      </DetailCard>,
    )

    expect(markup).toContain('<dl')
    expect(markup).toContain('<dt')
    expect(markup).toContain('<dd')
    expect(markup.indexOf('<dl')).toBeLessThan(markup.indexOf('<dt'))
  })

  it('renders the label and the value', () => {
    const body = text(
      renderToStaticMarkup(
        <DetailCard>
          <DetailRow label="os">linux</DetailRow>
        </DetailCard>,
      ),
    )

    expect(body).toContain('os')
    expect(body).toContain('linux')
  })

  // The callers that lay rows out on a shared key column supply their own list
  // classes. They used to supply their own nested `dl`, which would now be a dl
  // inside a dl - so the override replaces the class, not the element.
  it('lets a caller replace the divider layout without nesting a second dl', () => {
    const markup = renderToStaticMarkup(
      <DetailCard listClassName="grid grid-cols-subgrid">
        <DetailRow label="os">linux</DetailRow>
      </DetailCard>,
    )

    expect(markup).toContain('grid-cols-subgrid')
    expect(markup).not.toContain('divide-y')
    expect(markup.split('<dl').length - 1).toBe(1)
  })

  // A long fact name - a templated path, a fully-qualified module - was pinned
  // to max-content and then clipped by the card's overflow, so the label the
  // operator needed was the part that disappeared.
  it('lets a long label wrap rather than be clipped away', () => {
    const markup = renderToStaticMarkup(
      <DetailCard>
        <DetailRow label="a/very/long/templated/path">x</DetailRow>
      </DetailCard>,
    )

    expect(markup).toMatch(/<dt[^>]*class="[^"]*min-w-0/)
    expect(markup).toMatch(/<dt[^>]*class="[^"]*break-words/)
  })
})

describe('the remaining pieces', () => {
  it('DetailSection titles a group as an h2, so the page has an outline', () => {
    const markup = renderToStaticMarkup(
      <DetailSection label="facts">
        <p>body</p>
      </DetailSection>,
    )

    expect(markup).toContain('<h2')
    expect(text(markup)).toContain('facts')
    expect(markup).toContain('<section')
  })

  it('DetailSection renders an action beside its heading', () => {
    const markup = renderToStaticMarkup(
      <DetailSection label="facts" action={<button>refresh</button>}>
        <p>body</p>
      </DetailSection>,
    )

    expect(text(markup)).toContain('refresh')
  })

  it('DetailEmpty says what is missing rather than rendering a blank card', () => {
    expect(text(renderToStaticMarkup(<DetailEmpty>no schedules</DetailEmpty>))).toBe('no schedules')
  })

  // The skeleton is the shape of the page it stands in for, so the layout does
  // not jump when the real content arrives.
  it('DetailSkeleton renders placeholders and no copy at all', () => {
    const markup = renderToStaticMarkup(<DetailSkeleton />)

    expect(text(markup)).toBe('')
    expect(markup.split('data-slot="skeleton"').length - 1).toBeGreaterThan(1)
  })

  // The grid is the real page's grid rather than a string copy of it: the
  // skeleton used to re-type DetailColumns' template, and the pages built on
  // DetailGrid called it anyway - so a reactor showed a two-column placeholder
  // and then relaid out into three tiles, which is the shift a skeleton exists
  // to avoid.
  it('DetailSkeleton stands in for the body the page actually uses', () => {
    const columns = renderToStaticMarkup(<DetailSkeleton />)
    const grid = renderToStaticMarkup(<DetailSkeleton layout="grid" />)
    const real = renderToStaticMarkup(
      <DetailColumns aside={<p>aside</p>}>
        <p>body</p>
      </DetailColumns>,
    )

    expect(columns).toContain('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')
    // The same template the page renders, not a second copy of it that can
    // drift.
    expect(real).toContain('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')

    expect(grid).toContain('xl:grid-cols-3')
    expect(grid).not.toContain('minmax(0,2fr)')
  })

  // A document on a detail page has to be the same pane the documentation uses,
  // rather than a second way of rendering code - which includes the language
  // label and the keyboard-reachable region.
  it('DetailCode renders through the shared code pane', () => {
    const markup = renderToStaticMarkup(<DetailCode language="json">{'{"a": 1}'}</DetailCode>)

    expect(markup).toContain('aria-label="json code sample"')
    expect(markup).toContain('token property')
  })
})
