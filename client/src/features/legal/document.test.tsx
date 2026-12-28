import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { appRoute, rootRoute } from '@/app/routes'
import { legalRoute, publicPrivacyRoute, publicTermsRoute } from './routes'
import { View } from './views/View'
import { Privacy, Terms } from './views/public'

// The legal documents are 641 lines of somebody else's prose rendered inside a
// console that has a house style, and the two things that can go wrong are both
// silent.
//
// The first is voice. src/index.css lowercases every h1-h6 and every <nav> as
// chrome, on the reasoning that a heading is a word we wrote - which is right
// everywhere except here. These headings name regulations and jurisdictions,
// and without `data-verbatim` the privacy policy explained "gdpr" and told a
// reader about their rights in "(eea, uk & switzerland)". A document that
// misspells the regulation it is explaining is not a styling problem, and
// nothing about it looks broken in a screenshot.
//
// The second is the outline. For anyone reading a terms document with a screen
// reader, the heading levels *are* the navigation: a skipped level is a missing
// rung, and there is no visual symptom at all.

// Tag-stripped page text, with the entities React emits turned back into the
// characters the copy actually contains - `&` in "EEA, UK & Switzerland" is
// `&amp;` in the markup, and an assertion about the casing of a heading should
// not also be an assertion about HTML escaping.
function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
}

function headingLevels(markup: string): number[] {
  return [...markup.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]))
}

// The in-app combined page needs no providers at all: it reads no query, and
// its cross-references are in-page anchors rather than router links. That is
// itself part of the contract - a legal document has nothing to fetch.
function renderCombined(): string {
  const markup = renderToStaticMarkup(<View />)
  // A component that throws renders as the empty string, which contains no
  // lowercase "gdpr" either and would satisfy every casing assertion below.
  expect(markup.length).toBeGreaterThan(20000)
  return markup
}

// The public pages render off the root route, outside the app shell, with no
// session: no QueryClientProvider and no AuthProvider here on purpose, so
// anything on this path that reached for the signed-in account would throw and
// leave an empty string behind.
async function renderPublic(which: 'terms' | 'privacy'): Promise<string> {
  const rootRoute = createRootRoute()
  const path = `/legal/${which}`
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path,
        component: which === 'terms' ? Terms : Privacy,
      }),
      // The destinations the page links to. An unresolved `to` throws into the
      // router's boundary, which renders as an empty string.
      createRoute({ getParentRoute: () => rootRoute, path: '/login' }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: which === 'terms' ? '/legal/privacy' : '/legal/terms',
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  expect(markup.length).toBeGreaterThan(10000)
  return markup
}

describe('the legal documents', () => {
  it('keep the casing of the names they quote', async () => {
    for (const markup of [renderCombined(), await renderPublic('privacy')]) {
      const body = text(markup)

      // The regulation the section is about, named correctly.
      expect(body).toContain('GDPR')
      expect(body).toContain('CCPA/CPRA')
      expect(body).toContain('GitHub')
      // ...including inside a heading, which is where the lowercasing rule
      // reaches and where the old copy was rewritten.
      expect(body).toContain('9. your rights (EEA, UK & Switzerland)')
      expect(body).toContain('10. your rights (California & other US states)')
    }
  })

  // The casing above only survives because the document is wrapped in
  // `data-verbatim`; written into the copy without it, index.css lowercases the
  // headings back down and the test above passes on source that renders wrong.
  // So the mechanism is asserted too, and asserted as *enclosing* the headings:
  // the wrapper opens before the first quoted name on the page.
  it('opt out of the console-chrome lowercasing, around the whole document', async () => {
    for (const markup of [renderCombined(), await renderPublic('privacy')]) {
      expect(markup).toContain('data-verbatim')
      expect(markup.indexOf('data-verbatim')).toBeLessThan(markup.indexOf('GDPR'))
    }
  })

  // On the combined page the page's own h1 ("terms & privacy") is the console
  // naming a page, so it is chrome and stays in the lowercase voice - the
  // wrapper starts below it.
  it('leave the console’s own page heading in the console’s voice', () => {
    const markup = renderCombined()

    expect(markup.indexOf('terms &amp; privacy')).toBeLessThan(markup.indexOf('data-verbatim'))
  })

  it('step through heading levels without skipping one', async () => {
    for (const markup of [renderCombined(), await renderPublic('terms')]) {
      const levels = headingLevels(markup)

      expect(levels.filter((l) => l === 1)).toHaveLength(1)
      expect(levels[0]).toBe(1)
      expect(levels.length).toBeGreaterThan(20)
      for (let i = 1; i < levels.length; i++) {
        // Going back up any number of levels is fine; going down more than one
        // rung at a time is the missing-rung bug.
        expect(levels[i]).toBeLessThanOrEqual(levels[i - 1] + 1)
      }
    }
  })

  // The combined page's outline is one level deeper than a standalone page's,
  // because the page heading above it already took the h1. Pinned because the
  // temptation is to share one renderer between the two presentations, and
  // doing that silently gives one of them two h1s or a document whose sections
  // outrank its title.
  it('use different levels for the same words in the two presentations', async () => {
    expect(headingLevels(renderCombined()).slice(0, 3)).toEqual([1, 2, 3])
    expect(headingLevels(await renderPublic('terms')).slice(0, 3)).toEqual([1, 2, 2])
  })
})

describe('the in-document links', () => {
  // The contents list is the document's navigation, and an anchor whose target
  // has been renamed is a link that does nothing at all - no error, no
  // symptom, and no way to notice it except by clicking thirty-five links.
  it('every anchor in the contents has a target on the page', () => {
    const markup = renderCombined()
    const anchors = [...markup.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])

    expect(anchors.length).toBeGreaterThan(35)
    for (const anchor of anchors) expect(markup).toContain(`id="${anchor}"`)
  })

  // Anchored like the documentation's: a reader quoting a clause can copy a
  // link that lands on it.
  it('anchor each section heading to its own section', () => {
    const markup = renderCombined()

    expect(markup).toMatch(/<h3[^>]*><a href="#eligibility"/)
  })

  // Exactly one entry claims to be where the reader is. aria-current is the
  // only thing that tells a screen-reader user what the scroll-spy highlight
  // tells everyone else.
  it('mark one contents entry as the reader’s position', () => {
    expect(renderCombined().match(/aria-current="location"/g) ?? []).toHaveLength(1)
  })

  // The two documents reference each other, and where that reference should
  // point depends on which page is rendering it. On the combined page the other
  // document is further down the same page.
  it('resolve the cross-reference to an anchor on the combined page', () => {
    const markup = renderCombined()

    expect(markup).toContain('href="#document-privacy"')
    expect(markup).toContain('id="document-privacy"')
    expect(markup).toContain('href="#document-terms"')
    expect(markup).toContain('id="document-terms"')
    // ...and never out of the app shell onto the public standalone page, which
    // offers "back to sign in" as its only way out.
    expect(markup).not.toContain('href="/legal/privacy"')
  })

  it('resolve the cross-reference to the other route on a public page', async () => {
    const markup = await renderPublic('terms')

    expect(markup).toContain('href="/legal/privacy"')
    // The anchor would have no target here: the privacy policy is not on this
    // page, so the link would be inert.
    expect(markup).not.toContain('href="#document-privacy"')
  })
})

describe('a public legal page', () => {
  // Rendered with no QueryClientProvider, no AuthProvider and no cookie. If
  // anything on this path read the signed-in account it would throw, and the
  // length assertion in renderPublic would catch the empty string.
  it('renders signed out, with its own chrome', async () => {
    const markup = await renderPublic('terms')
    const body = text(markup)

    // Its own landmark: there is no sidebar <main> above it out here.
    expect(markup).toContain('<main')
    // The mark, which is the only evidence the visitor has that the link from
    // the login screen led where it claimed.
    expect(body).toContain('konfig')
    // A way back. A page with no sidebar and no back link is a dead end.
    expect(markup).toContain('href="/login"')
    expect(body).toContain('back to sign in')
    expect(body).toContain('terms of service')
  })

  it('renders each document rather than the same one twice', async () => {
    const terms = text(await renderPublic('terms'))
    const privacy = text(await renderPublic('privacy'))

    expect(terms).toContain('1. eligibility & acceptance')
    expect(privacy).toContain('1. who we are (controller)')
    expect(terms).not.toContain('1. who we are (controller)')
    expect(privacy).not.toContain('1. eligibility & acceptance')
  })

  // Eighteen numbered sections in one column had no contents at all, so a
  // visitor after one clause scrolled the whole policy to find it.
  it('carries a contents list whose every entry lands on a section', async () => {
    const markup = await renderPublic('privacy')
    const nav = /<nav[^>]*>([\s\S]*?)<\/nav>/.exec(markup)?.[1] ?? ''
    const entries = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])

    expect(entries.length).toBeGreaterThan(10)
    for (const id of entries) expect(markup).toContain(`id="${id}"`)
    expect(markup).toMatch(/<nav [^>]*aria-labelledby="privacy-contents-label"/)
  })

  it('anchors each section heading to its own section', async () => {
    const markup = await renderPublic('terms')

    expect(markup).toMatch(/<h2[^>]*><a href="#eligibility"/)
  })

  it('ends with a way back to the top of the page itself', async () => {
    const markup = await renderPublic('terms')

    expect(markup).toContain('href="#terms-top"')
    expect(markup).toMatch(/<main [^>]*id="terms-top"/)
  })

  // svh, not vh: a mobile browser's retracting address bar makes `vh` taller
  // than the viewport, and ESLint blocks the unit outright.
  it('does not measure itself against vh', async () => {
    const markup = await renderPublic('terms')

    expect(markup).not.toMatch(/\bh-screen|min-h-screen|\d+vh\b/)
  })

  // The renders above mount the page directly, which proves the page reads
  // nothing privileged but not that the route is reachable without a session.
  // That is a property of where it hangs: appRoute is the auth gate - its
  // beforeLoad clears the query cache and redirects to /login when there is no
  // account - so a public document has to hang off the root instead, and the
  // in-app combined page has to hang off appRoute. Moving either one is a
  // one-line change with no local symptom: /legal/terms under appRoute simply
  // bounces a signed-out visitor arriving from the login screen back to the
  // login screen.
  it('hangs off the root route rather than the gated app route', () => {
    expect(publicTermsRoute.options.getParentRoute?.()).toBe(rootRoute)
    expect(publicPrivacyRoute.options.getParentRoute?.()).toBe(rootRoute)
    expect(rootRoute.options.beforeLoad).toBeUndefined()

    expect(legalRoute.options.getParentRoute?.()).toBe(appRoute)
    expect(appRoute.options.beforeLoad).toBeTypeOf('function')
  })
})
