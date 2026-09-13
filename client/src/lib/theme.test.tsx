import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { applyTheme, getTheme, setTheme, useResolvedTheme, useTheme, type Theme } from './theme'

// The theme store replaced next-themes' `useTheme`, which the console never
// actually provided a provider for - so every consumer silently read "system"
// and the Toaster followed the OS instead of the app. These tests hold the two
// halves of the fix: that the preference is real and round-trips, and that
// nothing here takes the console down on a browser where storage is blocked.
//
// The module is written to survive being imported outside a browser (main.tsx
// and the Toaster both pull it in, and it is therefore evaluated in every view
// test), so bare node with no `localStorage`, no `window` and no `document` is
// the environment these run in until a test says otherwise.

// react's useSyncExternalStore is left alone unless `capturing` is set, in
// which case the store's subscribe function is handed over instead of being
// used. The module namespace is not configurable in ESM, so a spy is not an
// option and this indirection is.
const reactHooks = vi.hoisted(() => ({
  capturing: undefined as ((subscribe: (listener: () => void) => () => void) => void) | undefined,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore: (
      subscribe: (listener: () => void) => () => void,
      snapshot: () => unknown,
      serverSnapshot?: () => unknown,
    ) => {
      if (reactHooks.capturing) {
        reactHooks.capturing(subscribe)
        return 'dark'
      }
      return actual.useSyncExternalStore(subscribe, snapshot, serverSnapshot)
    },
  }
})

// browser installs the globals `applyTheme` touches. `matches` is the OS
// preference, which is the only thing `system` resolves against.
function browser(prefersDark: boolean) {
  const classList = new Set<string>()
  vi.stubGlobal('window', {
    matchMedia: () => ({
      matches: prefersDark,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  })
  vi.stubGlobal('document', {
    documentElement: {
      classList: {
        toggle: (name: string, on: boolean) => (on ? classList.add(name) : classList.delete(name)),
      },
    },
  })
  return classList
}

// os is `browser` with a media query that actually keeps its listeners, so a
// test can flip the OS preference the way the OS does - by firing a change -
// rather than by re-stubbing the global, which no subscriber would ever see.
function os(prefersDark: boolean) {
  const classList = new Set<string>()
  const listeners = new Set<() => void>()
  const query = {
    matches: prefersDark,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }
  vi.stubGlobal('window', { matchMedia: () => query })
  vi.stubGlobal('document', {
    documentElement: {
      classList: {
        toggle: (name: string, on: boolean) => (on ? classList.add(name) : classList.delete(name)),
      },
    },
  })
  return {
    isDark: () => classList.has('dark'),
    subscribed: () => listeners.size,
    flip(toDark: boolean) {
      query.matches = toDark
      for (const listener of [...listeners]) listener()
    },
  }
}

// storage installs a Storage-shaped global. `blocked` is Safari private mode:
// the object exists and looks right, and throws the moment it is written.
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

beforeEach(() => {
  browser(false)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('theme preference', () => {
  // index.html applies the same default inline before first paint. If this ever
  // disagreed with that, the console would paint dark and then flip to light on
  // hydration for anyone who had never chosen.
  it('defaults to dark where nothing was ever stored', () => {
    expect(getTheme()).toBe('dark')
  })

  it('round-trips every value in the union', () => {
    storage()

    for (const theme of ['light', 'system', 'dark'] as Theme[]) {
      setTheme(theme)
      expect(getTheme()).toBe(theme)
    }
  })

  // The settings page shows the difference. A browser with storage blocked still
  // applies the theme for this session, and telling the operator it will not be
  // remembered is better than silently forgetting it for them.
  it('reports whether the preference actually persisted', () => {
    storage()
    expect(setTheme('light')).toBe(true)

    storage(true)
    expect(setTheme('dark')).toBe(false)
  })

  it('survives a browser with no storage at all', () => {
    // No stub, so `localStorage` is node's bare global, whose `getItem` is not a
    // function - the case that took down every tooltip-rendering view test when
    // the equivalent read went unguarded.
    expect(() => setTheme('light')).not.toThrow()
    expect(setTheme('light')).toBe(false)
    // The preference still holds for the session even though it cannot be kept.
    expect(getTheme()).toBe('light')
  })

  it('still applies the theme when it could not be saved', () => {
    const classes = browser(false)
    storage(true)

    setTheme('dark')
    expect(classes.has('dark')).toBe(true)

    setTheme('light')
    expect(classes.has('dark')).toBe(false)
  })
})

describe('applyTheme', () => {
  it('resolves `system` against the OS rather than picking a side', () => {
    const onLightOs = browser(false)
    applyTheme('system')
    expect(onLightOs.has('dark')).toBe(false)

    const onDarkOs = browser(true)
    applyTheme('system')
    expect(onDarkOs.has('dark')).toBe(true)
  })

  it('ignores the OS for an explicit choice', () => {
    const classes = browser(true)

    applyTheme('light')
    expect(classes.has('dark')).toBe(false)

    applyTheme('dark')
    expect(classes.has('dark')).toBe(true)
  })

  // `system` is a standing promise to follow the OS, not a reading taken once
  // at boot. Without the subscription the document class stayed where it was
  // while the Toaster - which does subscribe, via useResolvedTheme - followed
  // the flip, so the app painted dark under light toasts.
  it('keeps following the OS after `system` is applied', () => {
    const osTheme = os(false)

    applyTheme('system')
    expect(osTheme.isDark()).toBe(false)

    osTheme.flip(true)
    expect(osTheme.isDark()).toBe(true)

    osTheme.flip(false)
    expect(osTheme.isDark()).toBe(false)
  })

  // A listener left behind would keep overwriting an explicit choice, and one
  // added per call would be an unbounded leak on a page open for days.
  it('unsubscribes once the preference is no longer `system`', () => {
    const osTheme = os(false)

    applyTheme('system')
    applyTheme('system')
    expect(osTheme.subscribed()).toBe(1)

    applyTheme('light')
    expect(osTheme.subscribed()).toBe(0)

    osTheme.flip(true)
    expect(osTheme.isDark()).toBe(false)
  })

  it('subscribes through setTheme too, and stops when the operator picks a side', () => {
    storage()
    const osTheme = os(false)

    setTheme('system')
    osTheme.flip(true)
    expect(osTheme.isDark()).toBe(true)

    setTheme('light')
    expect(osTheme.subscribed()).toBe(0)
    expect(osTheme.isDark()).toBe(false)
  })
})

// The store exists so that consumers outside any component owning theme state -
// the Toaster, above all - re-render when the preference changes. A `setTheme`
// that did not notify would leave toasts on the old theme until something else
// happened to re-render them, which is the exact next-themes bug this replaced.
describe('the store', () => {
  // The subscribe function is module-private: it only ever leaves the module as
  // the first argument to useSyncExternalStore. Intercepting that one call is
  // how a test gets hold of it, and it doubles as a check that useTheme is
  // wired to an external store at all rather than to component state - which is
  // the property the Toaster depends on.
  function capture(): (listener: () => void) => () => void {
    let subscribe: ((listener: () => void) => () => void) | undefined
    reactHooks.capturing = (sub) => {
      subscribe = sub
    }
    try {
      // Not a real hook call: useSyncExternalStore is intercepted above, so
      // this never reaches React's dispatcher and never needs a render.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      useTheme()
    } finally {
      reactHooks.capturing = undefined
    }
    if (!subscribe) throw new Error('useTheme is not backed by an external store')
    return subscribe
  }

  it('notifies subscribers when the preference changes, and stops on unsubscribe', () => {
    storage()
    let notified = 0
    const unsubscribe = capture()(() => {
      notified += 1
    })

    setTheme('light')
    expect(notified).toBe(1)

    setTheme('system')
    expect(notified).toBe(2)

    // A component that unmounted must not keep the store's listener alive; a
    // leak here is an unbounded Set on a page that is open for days.
    unsubscribe()
    setTheme('dark')
    expect(notified).toBe(2)
  })

  // Server rendering has no store to read, and useResolvedTheme's media query
  // has no `window` - so both need a snapshot that is simply the default rather
  // than a throw. Every view test in the repo renders through this path.
  it('renders outside a browser without touching window', () => {
    vi.unstubAllGlobals()

    function Probe() {
      return <span>{useTheme()}</span>
    }
    function ResolvedProbe() {
      return <span>{useResolvedTheme()}</span>
    }

    expect(renderToStaticMarkup(<Probe />)).toBe('<span>dark</span>')
    expect(renderToStaticMarkup(<ResolvedProbe />)).toBe('<span>dark</span>')
  })
})
