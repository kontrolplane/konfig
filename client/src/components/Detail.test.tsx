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
  DetailEmpty,
  DetailError,
  DetailGrid,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailSkeleton,
  DetailStates,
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

  // The title is the entity's own name - a hostname, a module path, an
  // operator's name - and index.css lowercases every h1 as chrome. Without the
  // opt-out, "web-01.EU" reached the operator as "web-01.eu": not a restyle, a
  // misreport of what the controlplane said.
  it('renders the title verbatim, because it is data and not our copy', async () => {
    const markup = await page({ title: 'web-01.EU' })

    expect(markup).toMatch(/<h1[^>]*data-verbatim/)
    expect(markup).toContain('web-01.EU')
  })

  describe('while the entity loads', () => {
    // A Skeleton is a div, and a div inside an h1 is invalid - the heading is
    // phrasing content only. So the placeholder sits beside the heading rather
    // than inside it, and the h1 stays in the outline with a name.
    it('keeps a named h1 rather than putting a div inside one', async () => {
      const markup = await page({ loading: true })

      expect(markup).toMatch(/<h1>loading<\/h1>/)
      expect(markup).not.toMatch(/<h1[^>]*>\s*<div/)
      expect(markup).toContain('data-slot="skeleton"')
    })

    // "loading" on its own tells a screen reader that something is busy without
    // saying which of six polling surfaces it is standing on.
    it('names what is loading when the page says what it is about', async () => {
      const markup = await page({ loading: true, subject: 'agent' })

      expect(text(markup)).toContain('loading agent')
    })

    // One announcement per surface, not one per placeholder: the heading and the
    // live region are the same sentence, so they are the same node.
    it('announces once, through a single role="status"', async () => {
      const markup = await page({ loading: true, subject: 'agent' })

      expect(markup.split('role="status"').length - 1).toBe(1)
      expect(markup).toMatch(/<div role="status" class="sr-only"><h1>loading agent<\/h1><\/div>/)
    })

    // Six grey bars are not six things to read out, and the container has to say
    // that what is on screen is not the final content.
    it('hides the placeholder and marks the container busy', async () => {
      const loading = await page({ loading: true })
      const loaded = await page()

      expect(loading).toMatch(
        /aria-hidden[^>]*data-slot="skeleton"|data-slot="skeleton"[^>]*aria-hidden/,
      )
      expect(loading).toContain('aria-busy="true"')
      // Distinct, not merely missing: the loaded page says it is not busy.
      expect(loaded).toContain('aria-busy="false"')
      expect(loaded).not.toContain('data-slot="skeleton"')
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

    // A fact can be a Skeleton (the loading page passes one) or carry an
    // unbroken value - a subject pattern, a templated path, a digest. A span
    // could hold neither: a div is not phrasing content, and without min-w-0 the
    // fact is floored at its content width and widens the page.
    it('holds each fact in a wrapper a div and a long value both survive', async () => {
      const markup = await page({ meta: ['nats.>.konfig.events.package.installed'] })

      expect(markup).toMatch(/<div class="inline-flex min-w-0 items-center gap-1.5 break-words"/)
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

  // This card replaces the whole page, back link included, so without the offer
  // of a way back the operator's only exit from a failed detail page is the
  // browser's back button. DetailNotFound always had the link.
  it('offers the way back when the page gives it one', async () => {
    const markup = await routed(
      <DetailError backTo="/profiles" backLabel="profiles">
        could not load this profile
      </DetailError>,
    )

    expect(text(markup)).toContain('back to profiles')
    expect(markup).toContain('<a')
    // Still the controlplane's story, not the git source's.
    expect(text(markup)).toContain('controlplane')
    expect(text(markup)).not.toContain('git source')
  })

  it('renders no link at all for the pages that pass no route', () => {
    expect(renderToStaticMarkup(<DetailError />)).not.toContain('<a')
  })

  // The one action this state has besides leaving, and only when the page can
  // take it: a retry button that does nothing is worse than none.
  it('offers a retry when the page passes one, busy while it runs', () => {
    expect(text(renderToStaticMarkup(<DetailError />))).not.toContain('retry')

    const idle = renderToStaticMarkup(<DetailError onRetry={() => {}} />)
    expect(text(idle)).toContain('retry')
    expect(idle).not.toMatch(/<button[^>]* disabled=""/)

    const busy = renderToStaticMarkup(<DetailError onRetry={() => {}} retrying />)
    expect(busy).toMatch(/<button[^>]* disabled=""/)
    expect(busy).toContain('aria-busy="true"')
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
  it('DetailSkeleton renders placeholders and no visible copy at all', () => {
    const markup = renderToStaticMarkup(<DetailSkeleton />)

    // The only text is the announcement, and it is sr-only.
    expect(text(markup)).toBe('loading')
    expect(markup).toContain('<p role="status" class="sr-only">loading</p>')
    expect(markup.split('data-slot="skeleton"').length - 1).toBeGreaterThan(1)
  })

  it('DetailSkeleton names what is loading, once', () => {
    const markup = renderToStaticMarkup(<DetailSkeleton subject="reactor" />)

    expect(text(markup)).toBe('loading reactor')
    expect(markup.split('role="status"').length - 1).toBe(1)
  })

  // The bars are decoration; the status line above them is the reading.
  it('DetailSkeleton marks itself busy and hides its bars from assistive tech', () => {
    const markup = renderToStaticMarkup(<DetailSkeleton />)

    expect(markup).toContain('aria-busy="true"')
    expect(markup).toMatch(/<div aria-hidden="true"[^>]*>\s*<div data-slot="skeleton"/)
  })

  // The reason `layout` exists: this stood in for the DetailColumns body on
  // every page, so reactors and schedules - which lay their cards out as equal
  // tiles - redrew from a wide column plus a narrow aside into a grid on the
  // frame their data landed, and a click aimed at a card landed on the next one.
  it('DetailSkeleton stands in for whichever body the page actually renders', () => {
    const columns = renderToStaticMarkup(<DetailSkeleton />)
    const grid = renderToStaticMarkup(<DetailSkeleton layout="grid" />)

    expect(columns).toContain('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')
    expect(columns).not.toContain('xl:grid-cols-3')

    expect(grid).toContain('md:grid-cols-2')
    expect(grid).toContain('xl:grid-cols-3')
    expect(grid).not.toContain('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')

    // Distinct shapes, not two spellings of one.
    expect(columns).not.toBe(grid)
  })

  // The grid skeleton is laid out by DetailGrid itself rather than by a re-typed
  // copy of its grid line, which is how the shapes drifted apart before.
  it('DetailSkeleton uses the same body primitives the real page does', () => {
    const grid = renderToStaticMarkup(<DetailSkeleton layout="grid" />)
    const real = renderToStaticMarkup(
      <DetailGrid>
        <p>a</p>
      </DetailGrid>,
    )
    const gridClass = /class="([^"]*grid[^"]*)"/.exec(real)?.[1]

    expect(gridClass).toBeTruthy()
    expect(grid).toContain(gridClass)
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

// The order of the branches, which is the whole reason this primitive exists.
// Twelve detail pages re-typed it, and the ones that got it wrong told an
// operator their entity "may have been removed from the git source" for a
// controlplane that never answered - because a failed request and a deleted
// profile both leave the entity undefined, and only the order distinguishes
// them.
describe('DetailStates', () => {
  type Profile = { name: string }

  const states = (props: Partial<Parameters<typeof DetailStates<Profile>>[0]> = {}) =>
    routed(
      <DetailStates
        isPending={false}
        isError={false}
        entity={undefined}
        subject="profile"
        backTo="/profiles"
        backLabel="profiles"
        {...props}
      >
        {(profile) => <p>loaded {profile.name}</p>}
      </DetailStates>,
    )

  const web: Profile = { name: 'web' }

  it('renders the content, and only the content, once the entity is there', async () => {
    const markup = await states({ entity: web })
    const body = text(markup)

    expect(body).toContain('loaded web')
    expect(markup).not.toContain('data-slot="skeleton"')
    expect(body).not.toContain('not found')
    expect(body).not.toContain('controlplane')
  })

  // A detail page keeps its back link while it loads: an operator who cannot
  // read the page must still be able to leave it.
  it('renders a named, busy skeleton while the request is in flight', async () => {
    const markup = await states({ isPending: true })
    const body = text(markup)

    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('data-slot="skeleton"')
    expect(body).toContain('loading profile')
    expect(markup.split('role="status"').length - 1).toBe(1)
    // The chrome is still there.
    expect(markup).toContain('<a')
    expect(body).toContain('profiles')
  })

  it('sends a failed request to the controlplane, naming the subject', async () => {
    const body = text(await states({ isError: true }))

    expect(body).toContain('could not load this profile')
    expect(body).toContain('controlplane')
    expect(body).not.toContain('git source')
  })

  it('sends a genuinely absent entity to the git source', async () => {
    const body = text(await states({}))

    expect(body).toContain('profile not found')
    expect(body).toContain('removed from the git source')
    expect(body).not.toContain('controlplane')
  })

  // The bug this closes. Both branches see `entity === undefined`; the order is
  // the only thing that keeps the error from being reported as a deletion.
  it('never reports a failed fetch as a deleted entity', async () => {
    const failed = text(await states({ isError: true }))
    const absent = text(await states({}))

    // Distinct readings, and neither carries the other's.
    expect(failed).not.toBe(absent)
    expect(failed).not.toContain('not found')
    expect(absent).not.toContain('unreachable')
  })

  // isPending wins outright: a request still in flight has not failed and its
  // entity is not absent, it is unknown. Reporting either is a guess.
  it('reports nothing at all about an entity while the request is in flight', async () => {
    const body = text(await states({ isPending: true, isError: true }))

    expect(body).toContain('loading profile')
    expect(body).not.toContain('controlplane')
    expect(body).not.toContain('not found')
  })

  // Deliberate, and documented on the prop: a stale entity plus a failed
  // refetch is an out-of-date page, and this console would rather say the
  // controlplane is unreachable than show one silently.
  it('prefers the failure to an entity left over from the last good fetch', async () => {
    const body = text(await states({ isError: true, entity: web }))

    expect(body).toContain('could not load this profile')
    expect(body).not.toContain('loaded web')
  })

  it('lets a page replace the copy for both of the empty states', async () => {
    const failed = text(await states({ isError: true, error: 'the fleet could not be read' }))
    const absent = text(
      await states({
        notFound: 'this agent is not enrolled',
        notFoundHint: 'it may have been deregistered from the fleet.',
      }),
    )

    expect(failed).toContain('the fleet could not be read')
    expect(absent).toContain('this agent is not enrolled')
    expect(absent).toContain('it may have been deregistered from the fleet.')
    // The agent page telling an operator to look in their git repo sends them
    // to the wrong place.
    expect(absent).not.toContain('git source')
  })

  // Reactors and schedules tile equal cards; everything else is a wide column
  // beside a narrow aside. A skeleton in the wrong shape is a layout jump on the
  // frame the data lands.
  it('stands in for the body layout the page will actually render', async () => {
    const columns = await states({ isPending: true })
    const grid = await states({ isPending: true, layout: 'grid' })

    expect(columns).toContain('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')
    expect(grid).toContain('xl:grid-cols-3')
    expect(columns).not.toBe(grid)
  })
})
