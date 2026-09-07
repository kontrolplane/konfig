import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { CountPill, PageHeader } from './PageHeader'

// The count pill was extracted because the automation hub rendered its own on
// nav cards with different padding, so the same pill was visibly two sizes on
// one screen. The header itself is the console's one list-page heading, and the
// rules worth holding are about what it does *not* render: a zero count, and a
// description nobody passed.

const header = (props: Parameters<typeof PageHeader>[0]) =>
  renderToStaticMarkup(<PageHeader {...props} />)

describe('CountPill', () => {
  it('is the secondary badge rather than a hand-rolled span', () => {
    const markup = renderToStaticMarkup(<CountPill count={12} />)

    expect(markup).toContain('data-slot="badge"')
    expect(markup).toContain('data-variant="secondary"')
    expect(markup).toContain('>12<')
  })

  // The pill sits beside a title whose count changes as data lands; without
  // tabular figures the heading jiggles sideways every time it does.
  it('uses tabular figures so the heading does not shift as the count changes', () => {
    expect(renderToStaticMarkup(<CountPill count={1} />)).toContain('tabular-nums')
  })

  it('takes a caller class without losing its own', () => {
    const markup = renderToStaticMarkup(<CountPill count={1} className="ml-1" />)

    expect(markup).toContain('ml-1')
    expect(markup).toContain('data-variant="secondary"')
  })
})

describe('PageHeader', () => {
  it('renders the title as the page’s h1', () => {
    expect(header({ title: 'agents' })).toContain('<h1 class="text-xl font-semibold">agents</h1>')
  })

  describe('the count', () => {
    it('shows a pill when there is something to count', () => {
      expect(header({ title: 'agents', count: 7 })).toContain('>7<')
    })

    // A zero pill beside a heading is decoration on top of an empty state that
    // already says the same thing, and it reads as a badge worth looking at.
    it('is omitted for zero, which the empty state below already says', () => {
      expect(header({ title: 'agents', count: 0 })).not.toContain('data-slot="badge"')
    })

    it('is omitted entirely when the caller passes no count', () => {
      expect(header({ title: 'agents' })).not.toContain('data-slot="badge"')
    })
  })

  it('renders a description only when there is one', () => {
    expect(header({ title: 'agents', description: 'every enrolled host' })).toContain(
      'every enrolled host',
    )
    expect(header({ title: 'agents' })).not.toContain('<p')
  })

  it('renders an action beside the title', () => {
    expect(header({ title: 'agents', action: <button>enrol</button> })).toContain('enrol')
  })

  // Threaded through because four feature pages re-typed `text-xl font-semibold`
  // rather than use this component, purely to adjust its margin.
  it('takes a caller class so a page does not have to re-type the heading', () => {
    expect(header({ title: 'agents', className: 'mb-8' })).toContain('mb-8')
  })
})
