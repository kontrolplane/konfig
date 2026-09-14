import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { TriangleAlert } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from './alert'

// This primitive was absent from the console, which is why a failed mutation
// surfaced three different ways depending on the page it happened on. The
// variants are the contract - an error and a warning must not be the same
// surface - and so is the `role` decision, which is deliberately the caller's.

describe('Alert', () => {
  it('renders a title and a description together', () => {
    const markup = renderToStaticMarkup(
      <Alert>
        <AlertTitle>git sync failed</AlertTitle>
        <AlertDescription>the last sync could not reach the remote.</AlertDescription>
      </Alert>,
    )

    expect(markup).toContain('git sync failed')
    expect(markup).toContain('the last sync could not reach the remote.')
    expect(markup).toContain('data-slot="alert-title"')
    expect(markup).toContain('data-slot="alert-description"')
  })

  describe('variants', () => {
    const variant = (v?: 'destructive' | 'warning' | 'info') =>
      renderToStaticMarkup(<Alert variant={v}>body</Alert>)

    // Each variant is a distinct token family. If two collapsed onto the same
    // one, an error and a heads-up would read identically, which is the
    // hand-rolled state this replaced.
    it('gives each severity its own token family', () => {
      expect(variant('destructive')).toContain('border-destructive/30')
      expect(variant('warning')).toContain('border-warning/30')
      expect(variant('info')).toContain('border-info/30')
    })

    // The neutral alert is a card, not a coloured banner: it is used for state
    // that is simply on screen, and tinting it would cry wolf.
    it('defaults to the neutral card surface', () => {
      expect(variant()).toContain('bg-card')
      expect(variant()).not.toContain('border-destructive')
      expect(variant()).not.toContain('border-warning')
      expect(variant()).not.toContain('border-info')
    })

    // The description inherits the variant's colour, so anything that dims it
    // spends the contrast budget of the one line that says what failed. It used
    // to carry `opacity-90`, which put destructive body copy at 4.15:1 and
    // warning at 4.02:1 against that variant's own /5 wash in the light theme -
    // both under 4.5, and this is 12px text. The title/description hierarchy is
    // weight and size, not opacity; if a future edit reaches for opacity here,
    // this fails.
    it('does not dim the description out of contrast', () => {
      const markup = renderToStaticMarkup(
        <Alert variant="destructive">
          <AlertTitle>could not save</AlertTitle>
          <AlertDescription>the controlplane refused the write.</AlertDescription>
        </Alert>,
      )

      expect(markup).toContain('data-slot="alert-description"')
      expect(markup).not.toContain('opacity-')
    })

    it('tints an icon to match its alert', () => {
      const markup = renderToStaticMarkup(
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>could not save</AlertTitle>
        </Alert>,
      )

      // `&` and `>` come back as entities in the class attribute, so decode
      // before naming the variant selector the way the source writes it.
      expect(markup.replace(/&amp;/g, '&').replace(/&gt;/g, '>')).toContain(
        '[&>svg]:text-destructive',
      )
      expect(markup).toContain('<svg')
    })
  })

  // Left to the caller on purpose. An alert already on screen describing static
  // state wants no role - announcing it on every page load is noise. One that
  // appears in response to something the operator just did wants role="alert",
  // or a failed action is silent.
  describe('the announcement role', () => {
    it('adds none of its own', () => {
      expect(renderToStaticMarkup(<Alert>body</Alert>)).not.toContain('role=')
    })

    it('lets a caller declare one', () => {
      expect(renderToStaticMarkup(<Alert role="alert">body</Alert>)).toContain('role="alert"')
    })
  })

  it('passes through arbitrary props and a caller class', () => {
    const markup = renderToStaticMarkup(
      <Alert className="mt-4" id="git-error" aria-live="polite">
        body
      </Alert>,
    )

    expect(markup).toContain('mt-4')
    expect(markup).toContain('id="git-error"')
    expect(markup).toContain('aria-live="polite"')
  })
})
