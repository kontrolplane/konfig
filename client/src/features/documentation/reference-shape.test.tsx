import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { sections } from './views/content'
import { View } from './views/View'

// The documentation page is a 1200-line document, and nobody re-reads 1200
// lines to review a copy edit. These are the four properties that hold its
// shape when nobody is looking at the whole of it:
//
//   - the heading outline, because for a screen-reader user the outline *is*
//     the table of contents on a page this long;
//   - the anchors, because every in-page cross-reference and five other
//     features deep-link into these section ids;
//   - no `vh` unit, because eslint cannot see the one place this page had one;
//   - every code sample inside its own scroll container, because an unbroken
//     100-column HCL sample is what scrolls a 375px phone sideways.
//
// It reads no api data, so §1's five states do not apply: there is no query in
// the feature at all (`routes.tsx` mounts the view directly and the view
// imports only static content), which is why there is no pending/error/empty
// coverage here and why adding a fetch to this page would need it.

const markup = renderToStaticMarkup(<View />)

// Heading opening tags in document order, as levels.
const outline = [...markup.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]))

function textOf(html: string) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&[a-z]+;|&#x?[0-9a-f]+;/gi, ' ')
    .trim()
}

describe('the documentation reference', () => {
  it('has exactly one h1, and it is the page title', () => {
    // PageHeader owns the h1. A section that reached for an h1 because it
    // wanted the size would give the page two document titles, and a screen
    // reader's heading list would then have no single root to start from.
    expect(outline.filter((level) => level === 1)).toHaveLength(1)
    expect(outline[0]).toBe(1)
    expect(markup).toMatch(/<h1[^>]*>documentation<\/h1>/)
  })

  it('never skips a heading level', () => {
    // The failure this catches is an h4 chosen for its font size. Jumping h2 to
    // h4 makes the skipped level look like a missing section, so the reader
    // navigating by headings cannot tell whether they have arrived at a
    // sibling or a child. `labelClass` is the way to get a smaller heading's
    // look without the wrong tag - the table of contents' own "on this page"
    // label uses it for exactly this reason, which is also why it does not
    // appear in this outline.
    const skips = outline
      .map((level, i) => ({ level, previous: outline[i - 1] ?? 0, i }))
      .filter(({ level, previous }) => level > previous + 1)
    expect(skips).toEqual([])
  })

  it('gives every section a heading, and every heading its section id', () => {
    // The nav and the body render from one array, so the assertion worth making
    // is that each entry actually reached the DOM with the id its anchor points
    // at - a section that renders without its id is a table-of-contents entry
    // that scrolls nowhere.
    for (const section of sections) {
      expect(markup).toContain(`id="${section.id}"`)
      expect(markup).toContain(`id="${section.id}-heading"`)
    }
    // Every h2 is a section heading, plus nothing else at that level.
    expect(outline.filter((level) => level === 2)).toHaveLength(sections.length)
  })

  it('resolves every in-page anchor to an id that exists', () => {
    // The prose cross-references sections by hand ("covered <a href='#requisites'>
    // below</a>"), so a renamed or removed section leaves a dead link that
    // renders and clicks and does nothing. Cheap to check, invisible otherwise.
    const ids = new Set([...markup.matchAll(/id="([^"]+)"/g)].map((m) => m[1]))
    const hashes = [...markup.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
    expect(hashes.length).toBeGreaterThan(sections.length)
    expect(hashes.filter((hash) => !ids.has(hash))).toEqual([])
  })

  it('keeps the section ids five other features deep-link into', () => {
    // These are not internal names. FlowPanel's `docs` prop, the source page's
    // "read the documentation" link, ConnectSource, RepositoryCard and the
    // files page all navigate to /documentation#<id>. Renaming one of these
    // sections breaks a link in a feature that has no reason to be re-read
    // when this document is edited, and the broken link is silent: TanStack
    // Router happily navigates to a hash with no target.
    const linkedFrom = [
      'config-repo', // source/views/View.tsx, FlowPanel docs
      'events', // reactors detail, automation layout
      'file-store', // files/views/View.tsx
      'github-app', // source: ConnectSource, RepositoryCard
      'orchestrations', // automation layout
      'statuses', // FleetFlow
      'targeting', // ConfigFlow, modules detail
      'templating', // FleetFlow
      'cli', // FleetFlow
    ]
    const ids = new Set(sections.map((s) => s.id))
    expect(linkedFrom.filter((id) => !ids.has(id))).toEqual([])
  })

  it('renders the table of contents as a list of real anchors', () => {
    // A table of contents that is a stack of divs with onClick is unreachable
    // by keyboard and unlistable by a screen reader's links list. One <li> with
    // one <a href="#id"> per section, in the document's own order.
    const nav = /<nav[^>]*>([\s\S]*?)<\/nav>/.exec(markup)?.[1] ?? ''
    expect(nav).not.toBe('')
    const entries = [...nav.matchAll(/<li><a href="#([^"]+)"[^>]*>([^<]*)</g)]
    expect(entries.map((m) => m[1])).toEqual(sections.map((s) => s.id))
    // Compared against the escaped title: renderToStaticMarkup escapes `&` in
    // "requisites & ordering", and asserting against the raw string would fail
    // on six of the seventeen entries for a reason that has nothing to do with
    // the contents being right.
    expect(entries.map((m) => m[2])).toEqual(sections.map((s) => s.title.replaceAll('&', '&amp;')))
    // The nav is named, so it is announced as something other than "navigation".
    expect(markup).toMatch(/<nav [^>]*aria-labelledby="contents-label"/)
  })

  it('folds the contents behind a button that says what it controls', () => {
    // Below lg the columns stack, and seventeen links above the first sentence
    // were most of a phone screen. ContentsNav's own test holds the mechanics;
    // this holds that the page actually uses it on the real list.
    const nav = /<nav[^>]*>([\s\S]*?)<\/nav>/.exec(markup)?.[1] ?? ''
    expect(nav).toMatch(/<button [^>]*aria-expanded="false"[^>]*aria-controls="contents-list"/)
    expect(markup).toMatch(/id="contents-list"[^>]*class="[^"]*max-lg:hidden/)
  })

  it('anchors every section heading to its own section', () => {
    for (const section of sections) {
      expect(markup).toMatch(new RegExp(`id="${section.id}-heading"[^>]*><a href="#${section.id}"`))
    }
  })

  it('uses no vh unit anywhere in its class attributes', () => {
    // The sticky contents column was `lg:max-h-[calc(100vh-3rem)]`. §3 and the
    // eslint config both ban vh outright, and the config's regex
    // (`\[[0-9.]+vh\]`) misses it because the unit is inside a calc() - so this
    // assertion is the only thing standing between this page and the bug where
    // the last contents entries sit under iPad Safari's collapsed toolbar with
    // no way to scroll to them.
    const classes = [...markup.matchAll(/class="([^"]*)"/g)].map((m) => m[1])
    expect(classes.filter((value) => /\bvh\b|\d+vh|-screen\b/.test(value))).toEqual([])
    // And the replacement is actually there, rather than the cap having been
    // deleted - an uncapped sticky column is the original bug, not a fix.
    expect(markup).toContain('lg:max-h-[calc(100svh-3rem)]')
  })

  it('puts every code sample in its own horizontal scroll container', () => {
    // A 100-column HCL sample is wider than a 375px phone and has no break
    // opportunity in it. Unwrapped, it widens the page body and scrolls the
    // whole document sideways, taking the sidebar and header with it. CodeBlock
    // owns the container; this asserts no sample ever renders outside one.
    const pres = [...markup.matchAll(/<pre([^>]*)>/g)].map((m) => m[1])
    expect(pres.length).toBeGreaterThan(20)
    expect(pres.filter((attrs) => !attrs.includes('overflow-x-auto'))).toEqual([])
    // And it is reachable without a pointer: a scrollable region needs a tab
    // stop (WCAG 2.1.1).
    expect(pres.filter((attrs) => !attrs.includes('tabindex="0"'))).toEqual([])
  })

  it('lets the browser skip off-screen section bodies, but never their anchors', () => {
    // Each body sits in a content-visibility: auto wrapper so the ~2000
    // elements below the fold are not laid out on first paint. The anchors must
    // stay outside it: the section id and the heading id belong to elements
    // that are always laid out, so a #hash jump and the scroll-spy measure
    // real boxes rather than a placeholder.
    const wrappers = [...markup.matchAll(/class="([^"]*\[content-visibility:auto\][^"]*)"/g)]
    expect(wrappers).toHaveLength(sections.length)
    // A skipped body with no intrinsic size collapses to zero height, which
    // would make the scrollbar (and every anchor below it) wrong until reached.
    expect(wrappers.filter((m) => !m[1].includes('[contain-intrinsic-size:auto_'))).toEqual([])
    for (const section of sections) {
      const heading = markup.indexOf(`id="${section.id}-heading"`)
      const sectionStart = markup.indexOf(`id="${section.id}"`)
      const wrapper = markup.indexOf('[content-visibility:auto]', heading)
      expect(sectionStart).toBeLessThan(heading)
      expect(heading).toBeLessThan(wrapper)
    }
  })

  it('caps the body prose at a reading measure', () => {
    // Layout.tsx deliberately sets no max-width on the shell, and names this
    // page as one of the surfaces that must set its own. Without it a sentence
    // here spans a 2560px monitor.
    expect(markup).toContain('max-w-2xl')
  })

  it('writes every heading in the case index.css will render it in', () => {
    // index.css lowercases h1-h6 as chrome. That is right for our own copy and
    // wrong for anything else: an `HCL` keyword, a `konfig://` uri, an env var
    // or a product name in a heading is silently mangled, and the escape hatch
    // is `data-verbatim`. Asserting the headings are already lowercase means
    // the lowercasing is a no-op today, so a future heading that needs its
    // casing fails here rather than shipping wrong. (`code` and `pre` opt out
    // in index.css, so inline code inside a heading would be safe - no heading
    // uses any today.)
    const headings = [...markup.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g)].map((m) =>
      textOf(m[1]),
    )
    expect(headings.length).toBeGreaterThan(sections.length)
    for (const heading of headings) {
      if (heading === heading.toLowerCase()) continue
      // Not lowercase: it must have opted out, or index.css will rewrite it.
      expect(markup).toContain('data-verbatim')
    }
    expect(headings.filter((h) => h !== h.toLowerCase())).toEqual([])
  })
})
