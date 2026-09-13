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
//
// It is an AlertDialog, not a Dialog: role="alertdialog" is what tells a screen
// reader the dialog demands a response, and the action/cancel pairing and
// cancel-first focus become the primitive's contract instead of something this
// component happens to get right by DOM order.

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
    expect(markup).toContain('data-slot="alert-dialog-trigger"')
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

      expect(markup).not.toContain('data-slot="alert-dialog-trigger"')
      expect(text(markup)).not.toContain('delete web-01?')
    })

    it('still accepts a trigger alongside the controlled open state', () => {
      expect(text(dialog({ open: false }))).toContain('delete agent')
    })
  })

  // The open panel is genuinely out of reach here: Radix portals it, and with
  // no DOM to portal into the whole render collapses to an empty string. So the
  // parts that only exist while open - the confirm label and its variant, the
  // pending state that disables both buttons, the in-dialog error a rejected
  // onConfirm leaves behind - are not covered by this file. They need a DOM, and
  // this repo deliberately has none.
  it('renders nothing but the trigger, which is the whole of the closed state', () => {
    const markup = dialog()

    expect(markup).not.toContain('data-slot="alert-dialog-content"')
    expect(markup).not.toContain('data-slot="alert-dialog-footer"')
  })
})
