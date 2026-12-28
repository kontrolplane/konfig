import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { ContentsNav } from './ContentsNav'

// The disclosure is the whole point of the component, and every property of it
// that matters is visible in the static markup: what names the nav, what the
// button controls, and that the closed list is hidden only where it should be
// while its anchors stay in the page.
const render = (collapse?: 'below-lg' | 'always') =>
  renderToStaticMarkup(
    <ContentsNav label="on this page" labelId="toc-label" listId="toc-list" collapse={collapse}>
      <ul>
        <li>
          <a href="#one">one</a>
        </li>
        <li>
          <a href="#two">two</a>
        </li>
      </ul>
    </ContentsNav>,
  )

// The class attribute of the element carrying `id`.
function classOf(markup: string, id: string): string {
  return new RegExp(`id="${id}"[^>]*class="([^"]*)"`).exec(markup)?.[1] ?? ''
}

describe('the contents disclosure', () => {
  it('names the nav by a label that exists', () => {
    const markup = render()

    expect(markup).toMatch(/<nav [^>]*aria-labelledby="toc-label"/)
    expect(markup).toContain('id="toc-label"')
  })

  it('starts closed, and says what it controls', () => {
    const markup = render()

    expect(markup).toMatch(/<button [^>]*aria-expanded="false"/)
    expect(markup).toMatch(/<button [^>]*aria-controls="toc-list"/)
    expect(markup).toContain('id="toc-list"')
  })

  it('keeps every anchor in the markup while closed', () => {
    // Hidden by a class, not left unrendered: the links stay in the page source
    // for find-in-page once opened and for the tests that resolve them.
    const markup = render()

    expect(markup).toContain('href="#one"')
    expect(markup).toContain('href="#two"')
  })

  it('folds only below lg by default, with the button gone at lg', () => {
    const markup = render()

    expect(classOf(markup, 'toc-list').split(' ')).toContain('max-lg:hidden')
    expect(classOf(markup, 'toc-list').split(' ')).not.toContain('hidden')
    expect(markup).toMatch(/<button [^>]*class="[^"]*\blg:hidden\b/)
    // The visible label is the lg one, display:none below it where the button
    // takes over saying the same thing.
    expect(classOf(markup, 'toc-label').split(' ')).toContain('max-lg:hidden')
  })

  it('folds at every width when asked to', () => {
    const markup = render('always')

    expect(classOf(markup, 'toc-list').split(' ')).toContain('hidden')
    expect(markup).not.toMatch(/<button [^>]*class="[^"]*\blg:hidden\b/)
  })
})
