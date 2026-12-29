import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { DateTooltip } from './DateTooltip'
import { TooltipProvider } from '@/components/ui/tooltip'

// A date is prose, not a control, so its trigger is deliberately not a tab stop
// - these sit inside row links, and a focusable child there gives an operator
// two stops per row with the inner one leading nowhere. That decision is only
// safe because the exact instant is carried in the markup rather than being
// hover-only, which is what these tests hold.

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function render(date: string | null | undefined, className?: string) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <DateTooltip date={date} className={className} />
    </TooltipProvider>,
  )
}

const threeHoursAgo = new Date(Date.now() - 3 * HOUR).toISOString()

// The same format the component uses, spelled out here so a change to either has
// to be a deliberate change to both.
const absoluteOf = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'long' })

describe('DateTooltip', () => {
  it('shows the relative time, which is what an operator scans by', () => {
    expect(render(threeHoursAgo)).toContain('3h ago')
  })

  // Machine-readable, so the instant is available to anything parsing the page
  // rather than only to a human hovering it.
  it('carries the exact instant as a time element’s dateTime', () => {
    // Attribute names are case-insensitive in HTML and the renderer emits this
    // one as written, so the match is too.
    expect(render(threeHoursAgo)).toMatch(new RegExp(`<time [^>]*datetime="${threeHoursAgo}"`, 'i'))
  })

  // The tooltip panel is portalled and rendered on open, and it is switchable
  // off besides, so the hidden copy is the only read-out of the absolute
  // timestamp that always exists. Without it, "3h ago" is the entire answer a
  // screen reader gets, and timezone clarity was the point of the pairing.
  it('states the absolute timestamp for a reader, not only on hover', () => {
    const markup = render(threeHoursAgo)

    expect(markup).toContain('sr-only')
    expect(markup).toContain(absoluteOf(threeHoursAgo))
  })

  // "14:03" is not an answer in a console where the reader, the controlplane and
  // the agent are routinely in three different zones, and the person reading it
  // is correlating against a log. The zone has to be in the string.
  describe('the absolute timestamp', () => {
    it('names the timezone explicitly', () => {
      const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
        .formatToParts(new Date(threeHoursAgo))
        .find((part) => part.type === 'timeZoneName')?.value

      expect(zone).toBeTruthy()
      expect(render(threeHoursAgo)).toContain(zone as string)
    })

    // The bare toLocaleString() this replaced carries no zone at all. Asserting
    // it is gone is what stops a later "simplification" back to it.
    it('is not the zoneless default format', () => {
      expect(render(threeHoursAgo)).not.toContain(new Date(threeHoursAgo).toLocaleString())
    })
  })

  // Every field this renders is nullable on the wire - a schedule that has never
  // run, an agent that has never checked in - and relativeTime's ladder falls
  // through all five rungs for an unparseable input and returns "NaNy ago".
  // A console that reports NaN has stopped reporting.
  describe('a date it cannot read', () => {
    it('says nothing was reported rather than computing on NaN', () => {
      for (const empty of ['', null, undefined]) {
        const markup = render(empty)

        expect(markup).toContain('unknown')
        expect(markup).not.toContain('NaN')
        expect(markup).not.toContain('Invalid Date')
      }
    })

    // A value arrived and it is not a timestamp. The line says the console's
    // word for it and the raw value is kept beside it, because that string is
    // the only clue as to which side produced it - and because a <time> whose
    // dateTime cannot be parsed is not a machine-readable instant at all.
    it('keeps an unparseable value available instead of dropping it', () => {
      const markup = render('yesterday-ish')

      expect(markup).toContain('unknown')
      expect(markup).toContain('yesterday-ish')
      expect(markup).toContain('data-verbatim')
      expect(markup).not.toContain('NaN')
      // No <time>: there is no instant to be machine readable about.
      expect(markup).not.toContain('<time')
    })
  })

  // relativeTime renders a future instant as "just now" rather than going
  // negative, deliberately (lib/utils.ts explains it, lib/utils.test.ts pins
  // it), and this component does not contradict it - two spellings of the same
  // gap is the drift the standard is trying to stop. What it adds is the reason:
  // "just now" for something that has not happened yet is otherwise a silent
  // clock-skew report, on an ops tool where skew between an agent and the
  // controlplane is ordinary and is exactly what an ordering problem looks like.
  describe('a timestamp ahead of the browser’s clock', () => {
    const threeHoursAhead = new Date(Date.now() + 3 * HOUR).toISOString()

    it('keeps relativeTime’s word on the line', () => {
      expect(render(threeHoursAhead)).toContain('just now')
    })

    it('says the timestamp is ahead, beside the timestamp that shows it', () => {
      expect(render(threeHoursAhead)).toContain('ahead of this browser')
    })

    // Seconds of skew are noise, not a finding. Annotating every row in a fleet
    // with a clock note would make the note worthless.
    it('says nothing for skew inside tolerance', () => {
      const markup = render(new Date(Date.now() + 30_000).toISOString())

      expect(markup).toContain('just now')
      expect(markup).not.toContain('ahead of this browser')
    })

    it('says nothing about clocks for an ordinary past timestamp', () => {
      expect(render(threeHoursAgo)).not.toContain('ahead of this browser')
    })
  })

  // A formatted timestamp is data. These land inside nav, buttons and card
  // titles, all of which index.css lowercases, so without this "Sep 14" is
  // rendered as "sep 14" - the console restating what it was told in a form it
  // was not told it in.
  it('is exempt from the console’s lowercasing chrome', () => {
    expect(render(threeHoursAgo)).toContain('data-verbatim')
  })

  // The failure mode here is a native `title=`, which would say the same thing
  // but is keyboard-unreachable and stacks a second, unstyled browser tooltip
  // beside the console's own.
  it('does not fall back to a native title attribute', () => {
    expect(render(threeHoursAgo)).not.toContain('title=')
  })

  it('is not a tab stop, because it sits inside row links', () => {
    expect(render(threeHoursAgo)).not.toContain('tabindex')
  })

  it('threads a caller class onto the time element', () => {
    expect(render(threeHoursAgo, 'text-xs')).toMatch(/<time[^>]*class="[^"]*\btext-xs\b/)
  })

  // The label re-renders on the shared tick with nobody touching the page, so
  // its digits must not change width as "9s ago" becomes "10s ago".
  it('sets the relative label in tabular figures', () => {
    expect(render(threeHoursAgo)).toMatch(/<time[^>]*class="[^"]*\btabular-nums\b/)
  })
})
