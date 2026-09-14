import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { KontrolplaneLockup, Logo } from './Logo'

// Two marks that look alike and say different things: this console's own logo
// spells "konfig", and the brand lockup spells "kontrolplane". Getting them the
// wrong way round attributes the product to the wrong name, which is why they
// are separate exports rather than a variant of one.
//
// The svgs are inlined at build time with Vite's `?raw`, so the markup here is
// the real artwork rather than a stub - which is also what makes the accessible
// naming assertions worth having: the mark master carries its own
// <title>kontrolplane</title>, and it must not leak out of the konfig logo.

describe('Logo', () => {
  it('renders the wordtext, which is where the accessible name comes from', () => {
    expect(renderToStaticMarkup(<Logo />)).toContain('konfig')
  })

  // The lockup is the mark plus the word. The word is the accessible name and
  // the mark is decoration beside it, so naming the mark as well would have a
  // link in the sidebar announce "konfig konfig".
  describe('the lockup', () => {
    it('pairs the artwork with the word', () => {
      const markup = renderToStaticMarkup(<Logo variant="lockup" />)

      expect(markup).toContain('<svg')
      expect(markup).toContain('konfig')
    })

    it('hides the artwork from assistive tech, leaving one name', () => {
      const markup = renderToStaticMarkup(<Logo variant="lockup" />)

      expect(markup).toContain('aria-hidden="true"')
      expect(markup).not.toContain('aria-label')
    })

    // The mark master is the brandbook's file and carries its own
    // <title>kontrolplane</title>. aria-hidden on the wrapper is what keeps that
    // title from being announced beside the word "konfig" - the console would
    // otherwise name itself after the organisation in the sidebar.
    it('does not let the master’s own title name this console', () => {
      const markup = renderToStaticMarkup(<Logo variant="lockup" />)

      // The artwork really does carry that title - assert it, so this test
      // cannot pass by the title having quietly gone away - and assert it sits
      // inside the aria-hidden wrapper rather than beside it.
      expect(markup).toContain('<title>kontrolplane</title>')
      expect(markup.indexOf('aria-hidden="true"')).toBeLessThan(
        markup.indexOf('<title>kontrolplane</title>'),
      )
    })
  })

  // The mark alone has no word beside it to borrow a name from, so it has to
  // carry one itself, and it must be this console's name rather than the
  // artwork's.
  describe('the mark on its own', () => {
    it('names itself konfig', () => {
      const markup = renderToStaticMarkup(<Logo variant="mark" />)

      expect(markup).toContain('role="img"')
      expect(markup).toContain('aria-label="konfig"')
    })

    it('is not a second, unnamed copy of the wordtext', () => {
      expect(renderToStaticMarkup(<Logo variant="mark" />)).not.toContain('>konfig<')
    })
  })

  // The wordtext without the mark, for a surface that has a mark of its own
  // already.
  it('renders the word alone for the wordmark variant', () => {
    const markup = renderToStaticMarkup(<Logo variant="wordmark" />)

    expect(markup).toContain('konfig')
    expect(markup).not.toContain('<svg')
  })

  // The artwork is sized in `em` so the whole lockup scales with the caller's
  // text-* class. The PNG this replaced was a fixed h-5, so on the login page
  // (text-3xl) the mark rendered at a third of the height of the word beside it.
  // One value, written once, shared by both marks.
  it('sizes the artwork against the caller’s text size, not a fixed height', () => {
    expect(renderToStaticMarkup(<Logo variant="mark" />)).toContain('h-[1.15em]')
    expect(renderToStaticMarkup(<KontrolplaneLockup />)).toContain('h-[1.15em]')
  })

  it('threads a caller class without dropping its own', () => {
    const markup = renderToStaticMarkup(<Logo className="text-3xl" />)

    expect(markup).toContain('text-3xl')
    expect(markup).toContain('font-mono')
  })

  // The mark is the brandbook's currentColor master, inlined rather than fetched
  // so it inherits `color` from whatever surface it lands on - one file, both
  // themes, no filter. The PNG before it was inverted for the light theme, which
  // maps the asset rather than the surface and so produced black regardless of
  // what was behind it.
  it('inherits its colour from the surface instead of declaring one', () => {
    const markup = renderToStaticMarkup(<Logo variant="mark" />)

    expect(markup).toContain('currentColor')
  })
})

describe('KontrolplaneLockup', () => {
  // This one is the organisation, not the console. A surface that attributes the
  // product - an about panel, a login footer - needs the name the artwork
  // actually spells, and an image with no name at all is an unlabelled graphic
  // in the middle of a sentence about who made this.
  it('names itself kontrolplane, not konfig', () => {
    const markup = renderToStaticMarkup(<KontrolplaneLockup />)

    expect(markup).toContain('role="img"')
    expect(markup).toContain('aria-label="kontrolplane"')
    expect(markup).not.toContain('aria-label="konfig"')
  })

  it('threads a caller class', () => {
    expect(renderToStaticMarkup(<KontrolplaneLockup className="h-6" />)).toContain('h-6')
  })
})
