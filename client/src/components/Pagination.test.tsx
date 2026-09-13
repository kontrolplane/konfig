import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Pagination, pageBounds } from './Pagination'

// The range line is the only place the console states how much data there is, so
// its arithmetic is what an operator trusts when they are counting agents or
// events. Pages are 0-indexed, which is exactly the sort of thing an off-by-one
// hides in - hence the boundary cases below rather than one happy path.

function render(page: number, limit: number, total: number) {
  return renderToStaticMarkup(
    <Pagination page={page} limit={limit} total={total} onPageChange={() => {}} />,
  )
}

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

describe('Pagination', () => {
  // A pager under a five-row table is chrome that says nothing: there is nowhere
  // to go and the count is already the row count.
  describe('when everything fits on one page', () => {
    it('renders nothing', () => {
      expect(render(0, 25, 25)).toBe('')
      expect(render(0, 25, 4)).toBe('')
      expect(render(0, 25, 0)).toBe('')
    })

    // Unless the reader is not on that page. Hiding on the fit alone stranded
    // them: a filter that narrows the result set to ten rows under someone
    // sitting on page 3 removed the only control that could take them back,
    // leaving an empty table, no pager and no explanation while the caller's
    // page state stayed at 3.
    it('stays mounted when the reader is past the end of it', () => {
      const stranded = render(3, 25, 10)

      expect(stranded).not.toBe('')
      expect(text(stranded)).toContain('page 1 of 1')
      expect(text(stranded)).toContain('showing 1 to 10 of 10')
      // Nowhere to go from here, so neither control invites a click.
      expect(/aria-label="previous page"[^>]*disabled/.test(stranded)).toBe(true)
      expect(/aria-label="next page"[^>]*disabled/.test(stranded)).toBe(true)
    })

    // The boundary: exactly one full page is hidden, one item more is not.
    it('appears as soon as there is a second page', () => {
      expect(render(0, 25, 26)).not.toBe('')
      expect(text(render(0, 25, 26))).toContain('page 1 of 2')
    })
  })

  describe('the result range', () => {
    it('counts from one on the first page', () => {
      expect(text(render(0, 25, 60))).toContain('showing 1 to 25 of 60')
    })

    it('offsets by the page on a middle page', () => {
      expect(text(render(1, 25, 60))).toContain('showing 26 to 50 of 60')
    })

    // The failure this guards is a last page that claims to show more rows than
    // exist - "showing 51 to 75 of 60" - which makes the whole count look wrong.
    it('stops at the total on a partial last page', () => {
      expect(text(render(2, 25, 60))).toContain('showing 51 to 60 of 60')
    })

    it('is correct when the last page holds exactly one item', () => {
      expect(text(render(2, 25, 51))).toContain('showing 51 to 51 of 51')
    })

    it('is correct when the total divides evenly', () => {
      expect(text(render(1, 25, 50))).toContain('showing 26 to 50 of 50')
    })
  })

  describe('the page count', () => {
    it('rounds a partial page up rather than dropping it', () => {
      expect(text(render(0, 25, 51))).toContain('page 1 of 3')
    })

    it('numbers pages from one for the reader, though the prop is 0-indexed', () => {
      expect(text(render(0, 10, 30))).toContain('page 1 of 3')
      expect(text(render(2, 10, 30))).toContain('page 3 of 3')
    })
  })

  // The page number is the caller's state and the total is the server's, so the
  // two can disagree: a filter that shrinks the result set under a reader who is
  // already on page 4 is the ordinary way it happens.
  describe('when the page is past the end', () => {
    it('shows the last page rather than a range that runs backwards', () => {
      // Unclamped this read "showing 31 to 20 of 20" on "page 4 of 2".
      expect(text(render(3, 10, 20))).toContain('showing 11 to 20 of 20')
      expect(text(render(3, 10, 20))).toContain('page 2 of 2')
    })

    it('leaves the controls pointing where the reader actually is', () => {
      const beyond = render(3, 10, 20)

      // Previously prev was enabled and next disabled, which invited a click
      // back to a page 3 that does not exist.
      expect(/aria-label="previous page"[^>]*disabled/.test(beyond)).toBe(false)
      expect(/aria-label="next page"[^>]*disabled/.test(beyond)).toBe(true)
    })
  })

  describe('the controls', () => {
    // Icon-only buttons; without these names a screen reader announces two
    // unlabelled buttons and the pager is unusable.
    it('names both directions', () => {
      const markup = render(1, 25, 60)

      expect(markup).toContain('aria-label="previous page"')
      expect(markup).toContain('aria-label="next page"')
    })

    // A disabled control at the end of the range is what tells a keyboard or
    // screen-reader user they have run out, rather than letting them click into
    // a page that does not exist.
    it('disables the direction there is nothing in', () => {
      const first = render(0, 25, 60)
      expect(/aria-label="previous page"[^>]*disabled/.test(first)).toBe(true)
      expect(/aria-label="next page"[^>]*disabled/.test(first)).toBe(false)

      const last = render(2, 25, 60)
      expect(/aria-label="previous page"[^>]*disabled/.test(last)).toBe(false)
      expect(/aria-label="next page"[^>]*disabled/.test(last)).toBe(true)
    })

    it('leaves both live in the middle of the range', () => {
      const middle = render(1, 25, 60)

      expect(/aria-label="previous page"[^>]*disabled/.test(middle)).toBe(false)
      expect(/aria-label="next page"[^>]*disabled/.test(middle)).toBe(false)
    })
  })

  describe('what a screen reader is given', () => {
    // A named landmark rather than an unnamed div between the table and
    // whatever follows it.
    it('is a pagination landmark', () => {
      const markup = render(1, 25, 60)

      expect(markup).toContain('<nav')
      expect(markup).toContain('aria-label="pagination"')
    })

    // The range line is the only statement of what changed when the page moves;
    // without this a page change is silent while the table swaps underneath.
    it('announces the range when it changes', () => {
      expect(render(1, 25, 60)).toMatch(/aria-live="polite"/)
    })

    // Stepping to an end disables the button that was just pressed, and a
    // focused control that disables drops focus to <body>. The range line is
    // where focus goes instead, which is why it is focusable at all.
    it('keeps somewhere for focus to land when a control disables', () => {
      expect(render(1, 25, 60)).toMatch(/tabindex="-1"/i)
    })
  })
})

// The clamp used to be private to the component, and the caller is the one
// slicing the rows: two agent tabs had copied it back out verbatim to stay in
// step, and the pages that had not disagreed with their own pager.
describe('pageBounds', () => {
  it('gives the slice and the human range from the same numbers', () => {
    const bounds = pageBounds(1, 25, 60)

    expect(bounds).toMatchObject({ page: 1, pageCount: 3, start: 25, end: 50, from: 26, to: 50 })
  })

  it('stops the slice at the total on a partial last page', () => {
    expect(pageBounds(2, 25, 60)).toMatchObject({ start: 50, end: 60, from: 51, to: 60 })
  })

  // The same clamp the pager applies, now visible to the caller: unclamped, a
  // reader on page 4 of a result set that shrank to 20 rows was sliced rows
  // 30-40 of 20 - an empty table under a pager that said page 2.
  it('clamps a page past the end onto the last one', () => {
    expect(pageBounds(3, 10, 20)).toMatchObject({ page: 1, pageCount: 2, start: 10, end: 20 })
  })

  it('clamps a negative page onto the first', () => {
    expect(pageBounds(-2, 10, 20)).toMatchObject({ page: 0, start: 0, end: 10, from: 1 })
  })

  // An empty result set is one page, not zero, and counts from zero rather than
  // claiming to be showing item 1.
  it('reads as one empty page when there is nothing at all', () => {
    expect(pageBounds(0, 25, 0)).toMatchObject({
      page: 0,
      pageCount: 1,
      start: 0,
      end: 0,
      from: 0,
      to: 0,
    })
  })
})
