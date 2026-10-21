import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Logo } from './Logo'

describe('Logo', () => {
  it('renders the wordtext, which is where the accessible name comes from', () => {
    expect(renderToStaticMarkup(<Logo />)).toContain('konfig')
  })

  // The word is the accessible name and the mark is decoration beside it, so
  // naming the mark as well would have a link in the sidebar announce
  // "konfig konfig".
  it('leaves the mark unnamed, so there is one name', () => {
    expect(renderToStaticMarkup(<Logo />)).toContain('alt=""')
  })

  // The asset is white; light-theme surfaces are near-white, so it is inverted
  // there and left as authored in dark.
  it('inverts the white mark for the light theme only', () => {
    const markup = renderToStaticMarkup(<Logo />)

    expect(markup).toContain('invert')
    expect(markup).toContain('dark:invert-0')
  })

  // A fixed h-5 rendered the mark at a third of the word's height on the login
  // page (text-3xl).
  it('sizes the mark against the caller’s text size, not a fixed height', () => {
    expect(renderToStaticMarkup(<Logo />)).toContain('h-[1.15em]')
  })

  it('threads a caller class without dropping its own', () => {
    const markup = renderToStaticMarkup(<Logo className="text-3xl" />)

    expect(markup).toContain('text-3xl')
    expect(markup).toContain('font-mono')
  })
})
