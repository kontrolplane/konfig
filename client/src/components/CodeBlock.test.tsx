import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { CodeBlock } from './CodeBlock'
import { labelClass } from './typography'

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

  // The chrome bar's language is a label, and labelClass is where the console's
  // label style is defined. Fifteen places once hand-typed this triple, which is
  // how three variants of it ended up in the app at once.
  it('sets the language through labelClass rather than hand-typing it', () => {
    expect(html('x')).toContain(labelClass)
  })

  describe('a document bigger than the highlighter', () => {
    // The highlighter is a naive scan emitting a span per token, so a large
    // synced file used to stall the render and build a DOM node per word. What
    // must not happen is losing the document: an operator opened this to read
    // it, and truncating what they came for to save the colours is the wrong
    // trade.
    it('keeps every byte and drops only the highlighting', () => {
      const long = 'x'.repeat(100_001)
      const markup = html(long)

      expect(markup).toContain(long)
      expect(markup).not.toContain('token')
    })

    // This branch has no highlighter in front of it, so its escaping is React's
    // rather than escapeHtml's. If it were ever switched to
    // dangerouslySetInnerHTML for symmetry, a large config file containing
    // markup would become markup.
    it('is still not a way to inject markup', () => {
      const markup = html('<img src=x onerror="alert(1)">' + 'x'.repeat(100_001))

      expect(markup).toContain('&lt;img')
      expect(markup).not.toContain('<img')
    })

    it('highlights a document right up to the limit', () => {
      expect(html('true' + ' '.repeat(99_000))).toContain('token boolean')
    })
  })

  // The language is typed, but it arrives from a document's own metadata at some
  // call sites, so an unexpected value has to degrade rather than throw.
  // lib/highlight falls back to the HCL rules; the pane still says what it was
  // told, because claiming the sample is HCL when it is not is the worse lie.
  it('degrades to plain text for a language it does not know', () => {
    const markup = html('key: value', 'toml' as 'hcl')

    expect(markup).toContain('key: value')
    expect(markup).toContain('aria-label="toml code sample"')
  })

  // index.css sets `tab-size: 2` on every pre in the console, so a tab-indented
  // document must reach the pre as a tab rather than being expanded on the way.
  it('passes tabs through for the pre to render at the console tab size', () => {
    expect(html('block {\n\tname = "web"\n}')).toContain('\t')
  })

  // Wide content scrolls inside its own container; the page body never scrolls
  // sideways (standard §6). The pane is the container, which is also why it
  // needs the tab stop above.
  it('scrolls a long line inside the pane rather than the page', () => {
    const markup = html('x'.repeat(400))

    expect(markup).toMatch(/<pre[^>]*class="[^"]*overflow-x-auto/)
    expect(markup).toMatch(/<figure[^>]*class="[^"]*overflow-hidden/)
  })

  // The button's accessible name is fixed at "copy code" - aria-label wins over
  // the content - so the label swapping to "copied" is invisible to a screen
  // reader. The status node is the only thing that reports the outcome, and it
  // has to be in the tree while empty for the live region to fire at all.
  it('has a live region for the copy outcome, present before anything is copied', () => {
    const markup = html('x')

    expect(markup).toContain('role="status"')
    expect(markup).not.toContain('copied to the clipboard')
  })
})

// Indentation is structure in a config document, so the pane does not wrap by
// default; the toggle is for the one long command or url that otherwise has to
// be read by panning sideways. A toggle, so its state is aria-pressed rather
// than a name that changes under a screen reader.
describe('the wrap toggle', () => {
  it('is a pressed-state button, off by default', () => {
    const markup = html('x')

    expect(markup).toMatch(/<button[^>]*aria-pressed="false"[^>]*>.*wrap/)
    expect(markup).not.toContain('whitespace-pre-wrap')
  })
})
