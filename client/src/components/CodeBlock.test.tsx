import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { CodeBlock } from './CodeBlock'

// CodeBlock renders every config document the console shows - a profile's HCL, a
// reactor's args, the documentation samples - so its two obligations are
// accessibility (a sample wider than its column is a scrollable region, and a
// region that only a pointer can reach fails WCAG 2.1.1) and not turning the
// document it was handed into markup.

const html = (code: string, language?: 'hcl' | 'bash' | 'json' | 'conf') =>
  renderToStaticMarkup(<CodeBlock code={code} language={language} />)

describe('CodeBlock', () => {
  describe('keyboard reach', () => {
    // Without a tab stop the pane can be panned with a mouse and by no other
    // means. This affects every document the console renders, not just the docs
    // page, which is why it is on the primitive rather than at a call site.
    it('makes the scrollable pane a focusable group', () => {
      const markup = html('a very wide line that will not fit in its column')

      expect(markup).toMatch(/<pre[^>]*tabindex="0"/)
      // A group, deliberately not a region: a region is a landmark, and the
      // documentation page renders 31 of these, so the landmark list came out as
      // a dozen identical "hcl code sample" entries. The tab stop is the part
      // WCAG 2.1.1 needs and it does not require a landmark.
      expect(markup).toMatch(/<pre[^>]*role="group"/)
      expect(markup).not.toContain('role="region"')
    })

    // A scrollable group with no accessible name is announced as an unlabelled
    // container, which is worse than nothing when a page has several.
    it('names the group by its language', () => {
      expect(html('konfig apply', 'bash')).toContain('aria-label="bash code sample"')
      expect(html('{}', 'json')).toContain('aria-label="json code sample"')
    })

    // A static aria-label overrode the visible text, so the accessible name
    // stayed "copy code" after the button had flipped to "copied" and a screen
    // reader got no confirmation at all. The visible word is the name now; the
    // sr-only tail is what keeps 31 of these distinguishable on one page.
    it('gives the copy control a name that changes when it has copied', () => {
      const markup = html('x')

      expect(markup).not.toContain('aria-label="copy code"')
      expect(markup).toContain('copy')
      expect(markup).toContain('hcl code sample')
      expect(markup).toContain('type="button"')
    })
  })

  // A 400-line profile rendered at its natural height pushes everything below it
  // off the page. The cap is opt-in so a short sample is never boxed.
  describe('long documents', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')

    it('caps a capped pane and offers the full height', () => {
      const markup = renderToStaticMarkup(<CodeBlock code={long} maxHeight="32rem" />)

      expect(markup).toContain('max-height:32rem')
      expect(markup).toContain('show all 40 lines')
    })

    it('leaves a short document uncapped even when a cap is offered', () => {
      const markup = renderToStaticMarkup(<CodeBlock code={'a\nb\nc'} maxHeight="32rem" />)

      expect(markup).not.toContain('max-height')
      expect(markup).not.toContain('show all')
    })

    it('does not cap a document the caller said nothing about', () => {
      expect(html(long)).not.toContain('max-height')
    })

    // A controlplane parse error names a line; counting to 142 by hand is the
    // alternative. Numbered off the source, because a token can span a newline.
    it('numbers the lines when asked, off the source rather than the markup', () => {
      const markup = renderToStaticMarkup(<CodeBlock code={'a = "one\ntwo"\nb = 1'} lineNumbers />)
      const gutter = /<ol[^>]*>([\s\S]*?)<\/ol>/.exec(markup)?.[1] ?? ''

      expect(gutter.split('<li>').length - 1).toBe(3)
      expect(gutter).toContain('>3<')
      expect(html('a = 1')).not.toContain('<ol')
    })
  })

  // The chrome bar promises a grammar; the tokens have to be that grammar's.
  // Every sample used to run through the HCL rules whatever the label said.
  describe('language', () => {
    it('labels the pane and tags the code element with the language it used', () => {
      const markup = html('konfig apply --profile web', 'bash')

      expect(markup).toContain('>bash<')
      expect(markup).toContain('class="language-bash"')
      // The bash rules ran, not the HCL ones: a flag gets a token here.
      expect(markup).toContain('token attr-name')
    })

    it('defaults to hcl, which is what most of the console’s documents are', () => {
      const markup = html('name = "web"')

      expect(markup).toContain('>hcl<')
      expect(markup).toContain('class="language-hcl"')
    })
  })

  // The highlighted string is injected with dangerouslySetInnerHTML, and these
  // documents come off the wire. Escaping is checked exhaustively in
  // highlight.test.ts; this is the end-to-end check that nothing between the
  // highlighter and the DOM undoes it.
  it('cannot be made to inject markup by the document it renders', () => {
    const markup = html('<img src=x onerror="alert(1)">', 'conf')
    const body = /<code[^>]*>([\s\S]*)<\/code>/.exec(markup)?.[1] ?? ''

    expect(body).not.toBe('')
    // The word "onerror" is allowed to appear - it is what the document says.
    // What is not allowed is a tag: the only elements inside the pane are the
    // highlighter's own token spans.
    expect(body.replace(/<\/?span[^>]*>/g, '')).not.toContain('<')
    expect(body).toContain('&lt;img')
  })

  it('renders an empty document without collapsing its chrome', () => {
    const markup = html('')

    expect(markup).toContain('>copy<')
    expect(markup).toMatch(/<pre[^>]*role="group"/)
  })

  it('threads a caller class onto the figure', () => {
    expect(renderToStaticMarkup(<CodeBlock code="x" className="mt-6" />)).toContain('mt-6')
  })
})
