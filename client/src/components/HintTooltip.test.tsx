import { describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { HintTooltip } from './HintTooltip'
import { TooltipProvider } from '@/components/ui/tooltip'

// This component replaced eight copies of `<span tabIndex={0}>` inside a
// TooltipTrigger, which had three faults at once: no role, so assistive tech
// announced a bare "0"; a tab stop that carried nothing at all once tooltips
// were switched off; and, inside a RowLink, a click that navigated the row
// instead of doing nothing. Each of those is a test below.
//
// The tooltip panel itself is never in static markup - Radix renders it on open,
// through a portal - so everything asserted here is what survives with the panel
// closed, which is also what survives the disable-tooltips preference. That is
// the point rather than a limitation of the harness.

function render(node: ReactNode) {
  return renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>)
}

describe('HintTooltip', () => {
  // A real button is what makes Radix give the trigger its semantics, makes it a
  // legitimate tab stop, and gets it past RowLink's `a,button,input` guard. A
  // focusable span did none of the three.
  it('renders a real button, not a focusable span', () => {
    const html = render(<HintTooltip hint="the full id">abc123</HintTooltip>)

    expect(html).toContain('<button')
    expect(html).toContain('type="button"')
    expect(html).not.toContain('tabindex="0"')
  })

  // The hint is the meaning; the trigger is usually a truncation of it. Rendering
  // it sr-only is what makes the disable-tooltips preference safe to offer at
  // all - with the panel suppressed, this text is the only thing left saying
  // what "+2 more" or a seven-character sha actually is.
  it('keeps the hint in the markup for a reader, not only in the panel', () => {
    const html = render(<HintTooltip hint="a1b2c3d4e5f6">a1b2c3d</HintTooltip>)

    expect(html).toContain('a1b2c3d4e5f6')
    expect(html).toContain('sr-only')
    // The visible child is still there beside it.
    expect(html).toContain('a1b2c3d')
  })

  // This attribute is load-bearing rather than descriptive: List.tsx's RowLink
  // click guard keys off it by name. Rename or drop it and the event feed's
  // widest cell silently stops opening its row - a regression with no visual
  // trace, which is exactly why it is pinned here.
  describe('passthrough', () => {
    it('marks the trigger so RowLink lets the click through', () => {
      const html = render(
        <HintTooltip hint="the payload" passthrough>
          a converge finished
        </HintTooltip>,
      )

      expect(html).toContain('data-hint-passthrough')
    })

    it('is off by default, so a small hint swallows its own click', () => {
      const html = render(<HintTooltip hint="two more">+2 more</HintTooltip>)

      expect(html).not.toContain('data-hint-passthrough')
    })

    // A hint that navigates should look like it will, and one that does not
    // should not: the cursor is the only signal either way, since both are the
    // same button.
    it('reads as clickable only when a click does something', () => {
      expect(
        render(
          <HintTooltip hint="x" passthrough>
            y
          </HintTooltip>,
        ),
      ).toContain('cursor-pointer')
      expect(render(<HintTooltip hint="x">y</HintTooltip>)).toContain('cursor-default')
    })
  })

  // The dotted underline is the affordance that says "there is more here". A
  // trigger that already reads as interactive - a badge, an icon - turns it off,
  // which is why it is a prop rather than baked into the class list.
  it('underlines by default and can be told not to', () => {
    expect(render(<HintTooltip hint="x">y</HintTooltip>)).toContain('decoration-dotted')
    expect(
      render(
        <HintTooltip hint="x" underline={false}>
          y
        </HintTooltip>,
      ),
    ).not.toContain('decoration-dotted')
  })

  it('threads a caller class onto the trigger without dropping its own', () => {
    const html = render(
      <HintTooltip hint="x" className="font-mono">
        y
      </HintTooltip>,
    )

    expect(html).toContain('font-mono')
    expect(html).toContain('focus-ring')
  })

  // Almost nothing this wraps is our own words. The trigger is a `<button>` and
  // the panel is `[data-slot='tooltip-content']`, and index.css lowercases both -
  // so an audit entry's target, a file name, a hostname or a module path was
  // being restated in a case the console was not given. Our own hints are
  // written lowercase in the source already, so the exemption costs nothing.
  describe('casing', () => {
    it('exempts the trigger from the console’s lowercasing chrome', () => {
      const html = render(<HintTooltip hint="the full id">Modules/Nginx.hcl</HintTooltip>)

      expect(/<button[^>]*data-verbatim/.test(html)).toBe(true)
      // The value itself is untouched in the markup either way; the attribute is
      // the only thing that decides how it is painted.
      expect(html).toContain('Modules/Nginx.hcl')
    })

    // The panel carries the same exemption for the same reason, but it is
    // portalled and rendered only on open, so it is out of reach here - as the
    // file header says of everything about the panel. Noted rather than
    // silently untested.
  })

  // A hint is often rich (a list of names, a payload line), not a string. If it
  // could only be text the call sites would go back to smuggling markup in.
  it('accepts a node as the hint and still exposes its text', () => {
    const html = render(
      <HintTooltip
        hint={
          <>
            web-01, <strong>web-02</strong>
          </>
        }
      >
        +2 more
      </HintTooltip>,
    )

    expect(html).toContain('web-01')
    expect(html).toContain('web-02')
  })
})
