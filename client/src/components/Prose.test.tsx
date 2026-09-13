import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Prose } from './Prose'
import { CodeBlock } from './CodeBlock'

// Prose is one long class list, so unusually the classes *are* the contract -
// there is nothing else to assert. Two of them are here because they were real
// regressions rather than because they exist: h3 went unstyled, so every
// subheading in a 1300-line reference rendered as body text, and the inline-code
// chip was a plain descendant rule that also restyled every CodeBlock inside it.

// The variant selectors contain `&` and `>`, which the renderer escapes into
// entities on the way into the class attribute. Decoding them back is what lets
// a test name a class the way the source does.
function classes(node = <Prose>body</Prose>): string {
  return renderToStaticMarkup(node).replace(/&amp;/g, '&').replace(/&gt;/g, '>')
}

const html = () => classes()

describe('Prose', () => {
  // Tailwind's preflight resets headings to inherit. The documentation's own
  // wrapper styled a, code, li, strong and ul - but not h3 - so an operator
  // scanning the reference for a section had nothing to scan by.
  it('styles h3, which is how subheadings stop reading as body text', () => {
    expect(html()).toContain('[&_h3]:font-semibold')
    // A step above the body rather than level with it: the body is text-base,
    // so an h3 at text-base is a bold paragraph.
    expect(html()).toContain('[&_h3]:text-lg')
  })

  // This is the one surface in the console that is nothing but primary reading.
  // Muted is the secondary colour, and setting a whole document in it is what
  // makes long-form documentation tiring to read.
  it('sets the body in the foreground colour rather than muted', () => {
    expect(html()).toContain('text-foreground')
    expect(html()).not.toContain('text-muted-foreground')
    // The /90 contradicted the decision above: a document in 90% foreground is
    // a document set in a colour the console uses for nothing else.
    expect(html()).not.toContain('text-foreground/90')
  })

  // The readability fix this component was sized wrong for. text-sm is the
  // console's dense ui step - 12.6px under the 90% root - and max-w-2xl is a
  // ~92-character measure; the two of them together were what the 641-line
  // legal document and the 1353-line reference were being read at. Reading size
  // is a step up from the interface, on a shorter line, which is the same call
  // the brand's own tokens make (--fs-prose on --measure).
  it('reads at a reading size on a reading measure, not at ui density', () => {
    const classes = html()

    expect(classes).toContain('text-base')
    expect(classes).not.toContain('text-sm')
    expect(classes).toContain('max-w-[68ch]')
    expect(classes).not.toContain('max-w-2xl')
  })

  // Long-form gets the most open of the brand's four leading roles, and it is
  // taken from the token rather than re-picked here.
  it('takes its leading from the brand prose token', () => {
    expect(html()).toContain('leading-(--lh-prose)')
  })

  // prose-link is the utility that exists because "a link in a sentence" had
  // drifted into three appearances. The component named for prose was the one
  // place still spelling it out by hand.
  it('links through the shared prose-link utility rather than re-typing it', () => {
    const classes = html()

    expect(classes).toContain('[&_a]:prose-link')
    expect(classes).not.toContain('[&_a]:underline-offset-4')
  })

  it('gives lists their markers back, both ordered and unordered', () => {
    expect(html()).toContain('[&_ul]:list-disc')
    expect(html()).toContain('[&_ol]:list-decimal')
  })

  // The chip rule is scoped `:not(pre)>code` rather than `[&_code]`. As a plain
  // descendant rule it also hit every CodeBlock sample inside a Prose, giving
  // syntax-highlighted code an inline chip's background, padding and font-size -
  // so the one component that renders code properly was restyled by the
  // component wrapping it.
  it('scopes its inline-code chip so it cannot reach into a pre', () => {
    const classes = html()

    expect(classes).toContain('[&_:not(pre)>code]:bg-muted')
    // The unscoped form is the bug. If it ever reappears the chip is back on
    // every code sample in the documentation.
    expect(classes).not.toContain('[&_code]:')
  })

  // The rule above is a CSS selector, so a markup test cannot prove the cascade.
  // What it can prove is the shape the selector relies on: a CodeBlock nested in
  // a Prose still puts its `code` inside a `pre`, which is the only reason
  // `:not(pre)>code` excludes it. Change CodeBlock's markup and this fails.
  it('wraps a nested CodeBlock in the pre the exclusion depends on', () => {
    const nested = renderToStaticMarkup(
      <Prose>
        <CodeBlock code={'name = "web"'} />
      </Prose>,
    )

    expect(nested).toMatch(/<pre[^>]*>\s*<code/)
  })

  it('takes a caller class without losing its own', () => {
    const withClass = classes(<Prose className="mt-8">body</Prose>)

    expect(withClass).toContain('mt-8')
    expect(withClass).toContain('[&_ul]:list-disc')
  })

  it('renders its children', () => {
    expect(renderToStaticMarkup(<Prose>the rule is prose</Prose>)).toContain('the rule is prose')
  })
})
