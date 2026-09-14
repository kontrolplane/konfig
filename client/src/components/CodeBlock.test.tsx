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
    it('makes the scrollable pane a focusable region', () => {
      const markup = html('a very wide line that will not fit in its column')

      expect(markup).toMatch(/<pre[^>]*tabindex="0"/)
      expect(markup).toMatch(/<pre[^>]*role="region"/)
    })

    // A region with no accessible name is announced as an unlabelled landmark,
    // which is worse than no landmark at all when a page has several.
    it('names the region by its language', () => {
      expect(html('konfig apply', 'bash')).toContain('aria-label="bash code sample"')
      expect(html('{}', 'json')).toContain('aria-label="json code sample"')
    })

    it('gives the copy control an accessible name rather than a bare icon', () => {
      expect(html('x')).toContain('aria-label="copy code"')
      expect(html('x')).toContain('type="button"')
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

    expect(markup).toContain('aria-label="copy code"')
    expect(markup).toMatch(/<pre[^>]*role="region"/)
  })

  it('threads a caller class onto the figure', () => {
    expect(renderToStaticMarkup(<CodeBlock code="x" className="mt-6" />)).toContain('mt-6')
  })
})
