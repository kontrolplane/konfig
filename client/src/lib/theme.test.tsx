// Vite strips `?raw` and hands back the file's text, which is how the two
// cross-file pacts below are checked from a test. The suppression is needed
// because vite-env.d.ts declares no `?raw` modules; `*.html?raw` belongs there,
// and that file is owned elsewhere.
// @ts-expect-error - vite resolves ?raw at transform time; see vite-env.d.ts
import indexHtml from '../../index.html?raw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  applyTheme,
  getTheme,
  setTheme,
  THEME_COLOR,
  useResolvedTheme,
  useTheme,
  type Theme,
} from './theme'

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

// Every listener the module has attached to the OS-preference query, across
// every stub this file installs. followSystem() attaches exactly one for the
// life of the module - it is a document-lifetime subscription, not a per-render
// one - and when it fires it re-reads `window` and `document` through
// applyTheme, so the listener captured under the first stub keeps working
// against whichever stub is current. That is what lets the behaviour be
// asserted at all without exporting the listener.
const osListeners: (() => void)[] = []

// osChanged is the OS flipping its colour scheme mid-session: sunset, or an
// operator toggling their system appearance with the console open.
function osChanged() {
  if (osListeners.length === 0) {
    throw new Error('applyTheme never subscribed to the OS colour-scheme preference')
  }
  for (const listener of osListeners) listener()
}

// browser installs the globals `applyTheme` touches. `matches` is the OS
// preference, which is the only thing `system` resolves against.
function browser(prefersDark: boolean) {
  const classList = new Set<string>()
  vi.stubGlobal('window', {
    matchMedia: () => ({
      matches: prefersDark,
      addEventListener: (_event: string, listener: () => void) => {
        osListeners.push(listener)
      },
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

  // The class name is not an implementation detail: `.dark` is the selector
  // index.css hangs every dark-theme token off, and it is also where
  // `color-scheme: dark` lives - the declaration that tells the browser which
  // way to paint the UI we cannot style (scrollbars, the login form's autofill
  // background, the caret, native select popups). A different class name, or the
  // class landing on anything other than <html>, leaves those on the light side
  // over a dark console.
  it('toggles exactly the class index.css keys its tokens and color-scheme off', () => {
    const classes = browser(false)

    applyTheme('dark')
    expect([...classes]).toEqual(['dark'])

    applyTheme('light')
    expect([...classes]).toEqual([])
  })

  // A browser-shaped environment with no matchMedia (an older test dom, a
  // webview) must still get the class for an explicit choice rather than a
  // throw: the theme is chrome, and losing the whole page for it is the wrong
  // trade. `system` there has nothing to resolve against and falls to light,
  // which is what `?? false` says.
  it('survives a window with no matchMedia at all', () => {
    const classList = new Set<string>()
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {
      documentElement: {
        classList: {
          toggle: (name: string, on: boolean) =>
            on ? classList.add(name) : classList.delete(name),
        },
      },
    })

    expect(() => applyTheme('system')).not.toThrow()
    expect(classList.has('dark')).toBe(false)

    expect(() => applyTheme('dark')).not.toThrow()
    expect(classList.has('dark')).toBe(true)
  })
})

// `system` is a standing promise to follow the OS, not a reading taken once when
// the tab opened. applyTheme used to be a one-shot - main.tsx called it at
// startup, setTheme called it on a click - so an operator on `system` whose OS
// flipped at sunset kept this morning's class until they reloaded. And because
// useResolvedTheme subscribes to the media query on its own, the Toaster flipped
// while <html> did not: dark toasts over a light console, which is the same
// split this module was written to close, arriving from the other direction.
describe('following the OS while the preference is `system`', () => {
  it('re-applies on an OS change for `system`, and holds for an explicit choice', () => {
    browser(false)
    storage()

    // The first half proves the listener exists, fires, and reaches whatever
    // document is current when it fires - not the one it was attached under.
    setTheme('system')
    const flipped = browser(true)
    osChanged()
    expect(flipped.has('dark')).toBe(true)

    const flippedBack = browser(false)
    osChanged()
    expect(flippedBack.has('dark')).toBe(false)

    // The second half is the distinction that matters: an operator who chose
    // light chose light, and the OS going dark must not overrule them. The OS is
    // still dark here, so a listener that ignored the preference would show it.
    setTheme('light')
    const pinned = browser(true)
    osChanged()
    expect(pinned.has('dark')).toBe(false)

    setTheme('dark')
    const alsoPinned = browser(false)
    osChanged()
    expect(alsoPinned.has('dark')).toBe(false)
    // …and the explicit choice is still the one being painted: the OS change was
    // ignored, it did not reset anything.
    expect(getTheme()).toBe('dark')
  })

  // One listener for the life of the document, however many times applyTheme is
  // called. setTheme runs it on every click on the settings page, so a listener
  // per call would be an unbounded set of handlers on a page an operator leaves
  // open for days - and each one would re-apply the class, which is harmless but
  // is exactly the leak the effect-in-main.tsx alternative was rejected for.
  it('subscribes once however many times applyTheme runs', () => {
    browser(false)
    storage()

    const before = osListeners.length
    applyTheme('system')
    applyTheme('dark')
    setTheme('light')
    setTheme('system')

    expect(osListeners.length).toBe(before)
  })
})

describe('the browser chrome colour', () => {
  // The bar a phone browser draws around the page follows the console's theme,
  // not the OS: a dark console on a light phone used to sit under a white bar.
  it('points every theme-color meta at the resolved theme', () => {
    const metas = [new Map<string, string>(), new Map<string, string>()]
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener() {} }) })
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: () => {} } },
      querySelectorAll: (selector: string) => {
        expect(selector).toBe('meta[name="theme-color"]')
        return metas.map((attrs) => ({ setAttribute: (k: string, v: string) => attrs.set(k, v) }))
      },
    })

    applyTheme('dark')
    expect(metas.map((m) => m.get('content'))).toEqual([THEME_COLOR.dark, THEME_COLOR.dark])

    // `system` on a light OS resolves light, and both metas follow it.
    applyTheme('system')
    expect(metas.map((m) => m.get('content'))).toEqual([THEME_COLOR.light, THEME_COLOR.light])
  })

  // index.html carries the same two colours for the parse before any script,
  // and its pre-paint script repoints them; a drift is a bar that flips colour
  // a moment after load.
  it('ships the same colours in index.html', () => {
    const html: string = indexHtml

    expect(html).toContain(
      `<meta name="theme-color" content="${THEME_COLOR.light}" media="(prefers-color-scheme: light)" />`,
    )
    expect(html).toContain(
      `<meta name="theme-color" content="${THEME_COLOR.dark}" media="(prefers-color-scheme: dark)" />`,
    )
    expect(html).toContain(`dark ? '${THEME_COLOR.dark}' : '${THEME_COLOR.light}'`)
  })
})

// index.html applies the same preference inline, at parse time, before first
// paint - main.tsx is a deferred module, and <html> used to ship class="dark"
// hardcoded, so anyone who had chosen light got a full dark page flash on every
// load. Two copies of the same three lines are kept in step by a comment in each
// file, which is the kind of pact that rots silently: the symptom of a drift is a
// flash on load, which nobody files a bug for. This pins the three things that
// have to match - the storage key, the stored values that are honoured, and the
// default - so a change to one file fails here rather than on someone's screen.
describe('the pre-paint script in index.html', () => {
  it('reads the same key, honours the same values and defaults the same way', () => {
    const html: string = indexHtml

    expect(html).toMatch(/localStorage\.getItem\(\s*'theme'\s*\)/)
    expect(html).toMatch(/stored === 'light' \|\| stored === 'system' \? stored : 'dark'/)
    expect(html).toMatch(/matchMedia\(\s*'\(prefers-color-scheme: dark\)'\s*\)/)
    expect(html).toMatch(/classList\.add\(\s*'dark'\s*\)/)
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

  // useSyncExternalStore resubscribes whenever `subscribe` changes identity, so
  // an inline arrow there detached and reattached the media-query listener on
  // every render of the Toaster. Both stores have to hand React the same
  // function on every call.
  it('hands react the same subscribe functions on every render', () => {
    const seen: ((listener: () => void) => () => void)[] = []
    reactHooks.capturing = (sub) => {
      seen.push(sub)
    }
    try {
      // Not real hook calls, as in capture() above.
      useResolvedTheme()
      useResolvedTheme()
    } finally {
      reactHooks.capturing = undefined
    }

    // useTheme's store, then the OS-preference store, per call.
    expect(seen).toHaveLength(4)
    expect(seen[2]).toBe(seen[0])
    expect(seen[3]).toBe(seen[1])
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
