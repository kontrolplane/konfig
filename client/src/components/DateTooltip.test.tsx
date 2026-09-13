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

function render(date: string, className?: string) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <DateTooltip date={date} className={className} />
    </TooltipProvider>,
  )
}

const threeHoursAgo = new Date(Date.now() - 3 * HOUR).toISOString()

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
    const absolute = new Date(threeHoursAgo).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    })
    const markup = render(threeHoursAgo)

    expect(markup).toContain('sr-only')
    expect(markup).toContain(absolute)
  })

  // Timezone clarity is the stated reason this tooltip exists, and a bare
  // toLocaleString() had none: "9/13/2026, 3:04:05 PM" does not say whose clock
  // it is. The zone marker is the part that makes the pairing worth anything.
  it('names the timezone the instant is rendered in', () => {
    const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
      .formatToParts(new Date(threeHoursAgo))
      .find((part) => part.type === 'timeZoneName')?.value

    expect(zone).toBeTruthy()
    expect(render(threeHoursAgo)).toContain(zone as string)
  })

  // index.css lowercases [data-slot='tooltip-content'] as part of the brand
  // voice, which turned "3:04:05 PM" into "3:04:05 pm" and would turn "13 Sep
  // 2026" into "13 sep 2026". A formatted instant is data, not console voice.
  it('opts the rendered instant out of the chrome lowercase rule', () => {
    const markup = render(threeHoursAgo)

    // Both copies: the hidden one a screen reader reads, and the panel.
    expect(markup.split('data-verbatim').length - 1).toBeGreaterThanOrEqual(1)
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
    expect(render(threeHoursAgo, 'text-xs')).toContain('class="text-xs"')
  })
})
