import { describe, expect, it } from 'vitest'

import { getTooltipPreference, setTooltipPreference } from './tooltips'

// This module is evaluated wherever a Tooltip is rendered, which includes node
// (where `localStorage` is a global that is not a working Storage) and Safari
// private mode (where touching it throws). Importing it at all is most of the
// test: an unguarded read here took down every view test that renders a tooltip.
describe('tooltip preference', () => {
  it('defaults to on where there is no usable storage', () => {
    expect(getTooltipPreference()).toBe('on')
  })

  it('round-trips without a working storage backend', () => {
    setTooltipPreference('off')
    expect(getTooltipPreference()).toBe('off')

    setTooltipPreference('on')
    expect(getTooltipPreference()).toBe('on')
  })
})
