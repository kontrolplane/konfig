import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Pagination } from './Pagination'

// The range line is the only place the console states how much data there is, so
// its arithmetic is what an operator trusts when they are counting agents or
// events. Pages are 0-indexed, which is exactly the sort of thing an off-by-one
// hides in - hence the boundary cases below rather than one happy path.

function render(page: number, limit: number, total: number, busy?: boolean) {
  return renderToStaticMarkup(
    <Pagination page={page} limit={limit} total={total} busy={busy} onPageChange={() => {}} />,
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

    // An empty result set has no page to name, whichever page the caller thinks
    // it is on, and "showing 0 to 0 of 0" is a line that says nothing the list's
    // own empty panel does not already say better.
    it('renders nothing for no results at all, from any page', () => {
      expect(render(0, 25, 0)).toBe('')
      expect(render(6, 25, 0)).toBe('')
    })

    // But a caller sitting past a result set that now fits on one page is the
    // dead end: the list is fetching offset 75 of 20 and showing nothing, and if
    // the pager also disappears there is no control left that gets them back.
    // It renders, states the truth, and the effect tells the caller to move.
    it('still renders when the caller is past a single page of results', () => {
      const markup = render(3, 25, 20)

      expect(markup).not.toBe('')
      expect(text(markup)).toContain('showing 1 to 20 of 20')
      expect(text(markup)).toContain('page 1 of 1')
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

    // An exact multiple is where a `Math.ceil` on a fencepost shows up: 50 items
    // at 25 a page is two pages, not three, and the last page is full rather
    // than empty.
    it('does not invent an empty page at an exact multiple', () => {
      expect(text(render(1, 25, 50))).toContain('page 2 of 2')
      expect(text(render(0, 10, 100))).toContain('page 1 of 10')
      expect(text(render(9, 10, 100))).toContain('showing 91 to 100 of 100')
      expect(/aria-label="next page"[^>]*disabled/.test(render(9, 10, 100))).toBe(true)
    })

    // A single item over the page size is the other fencepost: one page of
    // twenty-five and one page of one, and the second page is not empty.
    it('is correct when the last page holds the overflow of one', () => {
      expect(text(render(1, 25, 26))).toContain('showing 26 to 26 of 26')
      expect(text(render(1, 25, 26))).toContain('page 2 of 2')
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
  //
  // The render-side clamp is what these cover. The other half of that fix - the
  // effect that tells the caller to move, because clamping the display alone
  // leaves the *query* keyed on page 4 and the table empty - is not covered:
  // renderToStaticMarkup does not run effects, and there is no DOM here to run
  // them in. Its guard (`total > 0`, so a shared ?page=6 link is not clamped to
  // 0 in the tick before its total arrives) is likewise uncovered.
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

  // Numbers that change under a five-second poll. Without tabular figures the
  // range line re-measures on every refetch and the controls beside it twitch,
  // which on a page an operator is clicking through is a click that lands on the
  // wrong thing.
  it('sets both number runs in tabular figures', () => {
    const markup = render(1, 25, 60)
    const tabular = markup.match(/tabular-nums/g) ?? []

    expect(tabular.length).toBe(2)
  })

  // At 375px the range line and the two controls do not share a row without one
  // of them being squeezed to nothing, so they stack and only un-stack at sm.
  it('stacks at the narrow end rather than squeezing', () => {
    const markup = render(1, 25, 60)

    expect(markup).toContain('flex-col')
    expect(markup).toContain('sm:flex-row')
  })

  describe('accessibility', () => {
    // Two unlabelled buttons at the end of a long table are not findable. A
    // named landmark is.
    it('is a named landmark rather than a loose pair of buttons', () => {
      const markup = render(1, 25, 60)

      expect(markup).toContain('<nav')
      expect(markup).toContain('aria-label="pagination"')
    })

    // Clicking next leaves focus on the chevron, whose own name does not change,
    // so without a live region the only thing that happens for a screen-reader
    // user is the table quietly swapping under them. It doubles as the marker
    // for which page is current: there are no per-page buttons here for
    // aria-current to sit on.
    it('announces which page is now showing', () => {
      expect(render(1, 25, 60)).toMatch(/role="status"[^>]*>page 2 of 3|page 2 of 3/)
      expect(render(1, 25, 60)).toContain('role="status"')
    })

    // The chevrons sit beside a name the button already carries, so announcing
    // them twice is noise.
    it('hides the chevrons from assistive tech', () => {
      const markup = render(1, 25, 60)

      expect((markup.match(/aria-hidden/g) ?? []).length).toBe(2)
    })
  })

  // §1: "page 2 is loading" and "page 2 is empty" are different readings, and a
  // pager that blanks or keeps a stale range with no marker says the second when
  // it means the first. The caller passes this from `isPlaceholderData`.
  describe('while the shown page is stale', () => {
    it('marks the surface busy and dims the range it is no longer sure of', () => {
      const markup = render(1, 25, 60, true)

      expect(markup).toContain('aria-busy="true"')
      expect(markup).toContain('opacity-60')
    })

    it('is not busy by default, so a settled pager is not permanently dimmed', () => {
      const markup = render(1, 25, 60)

      expect(markup).not.toContain('aria-busy="true"')
      expect(markup).not.toContain('opacity-60')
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
  // Dozens of pages is what an audit log or a long task history has, and
  // walking back to the newest one click at a time is the thing an operator
  // gives up on. Three pages are two clicks end to end, so the extra pair would
  // be chrome there.
  describe('the jump controls', () => {
    it('are not drawn for a short range', () => {
      const markup = render(1, 25, 60)

      expect(markup).not.toContain('aria-label="first page"')
      expect(markup).not.toContain('aria-label="last page"')
    })

    it('appear once the range is long, disabled at the end they would go to', () => {
      const first = render(0, 10, 100)
      expect(/aria-label="first page"[^>]*disabled/.test(first)).toBe(true)
      expect(/aria-label="last page"[^>]*disabled/.test(first)).toBe(false)

      const last = render(9, 10, 100)
      expect(/aria-label="first page"[^>]*disabled/.test(last)).toBe(false)
      expect(/aria-label="last page"[^>]*disabled/.test(last)).toBe(true)
    })
  })

  // A count an operator has to parse digit by digit is the wrong shape for the
  // one line whose job is saying how much there is.
  it('groups the thousands in the range and the page count', () => {
    const markup = text(render(40, 25, 12840))

    expect(markup).toContain(`showing ${(1001).toLocaleString()} to ${(1025).toLocaleString()}`)
    expect(markup).toContain(`of ${(12840).toLocaleString()}`)
  })
})
