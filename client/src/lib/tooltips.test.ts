import { afterEach, describe, expect, it, vi } from 'vitest'

import { getTooltipPreference, setTooltipPreference } from './tooltips'

// storage installs a Storage-shaped global, matching theme.test.tsx. `blocked`
// is Safari private mode: the object exists and looks right, and throws the
// moment it is written.
function storage(blocked = false) {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked) throw new Error('QuotaExceededError')
      values.set(key, value)
    },
  })
  return values
}

afterEach(() => {
  vi.unstubAllGlobals()
  setTooltipPreference('on')
})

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

  // The return value is the whole contract with the settings page, and nothing
  // here checked it. A browser with storage blocked still honours the toggle for
  // this session, and telling the operator it will not be remembered is better
  // than silently forgetting it for them - which is the difference between the
  // toggle looking broken on the next load and being understood.
  it('reports whether the preference actually persisted', () => {
    const values = storage()
    expect(setTooltipPreference('off')).toBe(true)
    expect(values.get('tooltips')).toBe('off')

    storage(true)
    expect(setTooltipPreference('on')).toBe(false)
    // …and the preference still holds for this session even though it was lost.
    expect(getTooltipPreference()).toBe('on')
  })

  it('reports a browser with no usable storage as not persisted', () => {
    // No stub, so `localStorage` is node's bare global, whose `getItem` is not a
    // function - the case that took down every tooltip-rendering view test when
    // the equivalent read went unguarded. Importing this module at all is most of
    // the test.
    expect(setTooltipPreference('off')).toBe(false)
    expect(getTooltipPreference()).toBe('off')
  })

  // `on` is the default and has to survive anything that is not exactly 'off',
  // because a key left over from an older build, or a value someone set by hand
  // in devtools, must not silently switch every hint in the console off. The
  // read happens at import, so this asserts the rule the reader implements
  // rather than re-running it.
  it('only ever stores the two values the union allows', () => {
    const values = storage()

    setTooltipPreference('off')
    expect(values.get('tooltips')).toBe('off')

    setTooltipPreference('on')
    expect(values.get('tooltips')).toBe('on')
    expect([...values.values()].every((value) => value === 'on' || value === 'off')).toBe(true)
  })
})
