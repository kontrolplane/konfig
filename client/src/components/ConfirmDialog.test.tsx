import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { ConfirmDialog } from './ConfirmDialog'
import { Button } from '@/components/ui/button'

// This is the console's only confirmation dialog (AGENTS.md: always confirm
// destructive actions with a dialog), so every destructive flow inherits
// whatever it does. What a static render can see is the closed state and the
// trigger - Radix mounts the panel through a portal on open, which
// renderToStaticMarkup has no DOM to portal into - and the closed state is
// exactly where the regression would be: a dialog whose body leaked onto the
// page, or a trigger that vanished.

const dialog = (props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) =>
  renderToStaticMarkup(
    <ConfirmDialog
      trigger={<Button variant="destructive">delete agent</Button>}
      title="delete web-01?"
      description="this deregisters the agent."
      onConfirm={() => {}}
      {...props}
    />,
  )

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

describe('ConfirmDialog', () => {
  it('renders its trigger, which is the only thing on the page until it opens', () => {
    const markup = dialog()

    expect(text(markup)).toContain('delete agent')
    expect(markup).toContain('data-slot="dialog-trigger"')
  })

  // The confirmation copy is the entire safety mechanism. Leaking it into the
  // page while closed means the warning is on screen for something the operator
  // has not asked to do yet.
  it('keeps the confirmation copy off the page while closed', () => {
    const markup = dialog()

    expect(text(markup)).not.toContain('delete web-01?')
    expect(text(markup)).not.toContain('this deregisters the agent.')
  })

  // Controlled mode exists because the thing that decides to confirm is not
  // always a trigger the operator clicked - promoting a member to owner arrives
  // as a Select value change. Without it that flow hand-rebuilt this dialog
  // inline, which is how one confirmation design starts becoming two.
  describe('controlled mode', () => {
    it('renders without a trigger at all', () => {
      const markup = dialog({ trigger: undefined, open: false })

      expect(markup).not.toContain('data-slot="dialog-trigger"')
      expect(text(markup)).not.toContain('delete web-01?')
    })

    it('still accepts a trigger alongside the controlled open state', () => {
      expect(text(dialog({ open: false }))).toContain('delete agent')
    })
  })

  // The open panel is genuinely out of reach here: Radix portals it, and with
  // no DOM to portal into the whole render collapses to an empty string -
  // verified, not assumed: rendering this component with `open` returns ''. So
  // everything that only exists while open is uncovered by this file, and the
  // list is worth naming because it is the console's entire destructive-action
  // guard:
  //
  //   - cancel being first in the DOM, which is what keeps Radix's open-focus
  //     off the confirm button. A dialog that opens with "deregister" focused is
  //     one stray Enter from a deregistration.
  //   - `disabled` + `aria-busy` + the spinner on the confirm button while the
  //     mutation runs, and `pendingLabel` replacing the verb.
  //   - staying open on a rejected onConfirm and rendering the message in a
  //     role="alert", instead of closing and losing it.
  //   - the error clearing when the dialog is dismissed and reopened.
  //   - Escape and the close button working mid-flight while a click outside
  //     does not.
  //   - `tone="default"` rendering a primary confirm instead of a red one.
  //
  // These need a DOM and this repo deliberately has none. They are behaviour a
  // DOM-capable harness should cover; nothing below should be read as covering
  // them.
  it('renders nothing but the trigger, which is the whole of the closed state', () => {
    const markup = dialog()

    expect(markup).not.toContain('data-slot="dialog-content"')
    expect(markup).not.toContain('data-slot="dialog-footer"')
  })

  it('renders as an empty string when open, which is why the list above exists', () => {
    expect(dialog({ trigger: undefined, open: true })).toBe('')
  })

  // The closed state must stay the closed state for every combination of props,
  // including the ones added for the in-flight and failure paths: a confirm
  // label, an in-flight label or a tone leaking onto the page would put a
  // destructive verb in front of an operator who has not asked for it.
  it('leaks nothing for any combination of the confirm props', () => {
    const markup = dialog({
      confirmLabel: 'deregister',
      pendingLabel: 'deregistering',
      tone: 'default',
    })

    expect(text(markup)).toBe('delete agent')
  })
})
