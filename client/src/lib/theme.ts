import { useSyncExternalStore } from 'react'

// Theme preference, persisted per-browser in localStorage and applied as the
// `dark` class on <html> (shadcn's dark-mode hook). Default is dark.
//
// This is an external store for the same reason the tooltip preference is: the
// Toaster primitive has to know the current theme to tint itself, and it sits
// outside any component that owns theme state. It used to read `useTheme()`
// from next-themes, but nothing in the app ever rendered a next-themes
// provider - so `theme` silently fell back to "system" and every toast followed
// the OS rather than the console. A user on a light OS running the console in
// its default dark theme got white toasts over a dark app.
//
// index.html applies the same preference inline before first paint; keep the
// default here and the default there in sync.
export type Theme = 'light' | 'dark' | 'system'

const KEY = 'theme'

// Wrapped and feature-detected the way the tooltip store is: this module is
// imported by main.tsx and by the Toaster, so it is evaluated everywhere, and
// Safari private mode throws outright on read. Losing a preference is a better
// outcome than taking the console down for one.
function storage(): Storage | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    if (typeof localStorage.getItem !== 'function') return undefined
    return localStorage
  } catch {
    return undefined
  }
}

function read(): Theme {
  const stored = storage()?.getItem(KEY)
  return stored === 'light' || stored === 'system' ? stored : 'dark'
}

let current: Theme = read()
const listeners = new Set<() => void>()

export function getTheme(): Theme {
  return current
}

// The colour a mobile browser paints its own chrome in - the status bar and
// address bar around the page - read from <meta name="theme-color">. Without one
// the console sat inside a white Safari bar in dark mode and a grey Chrome one
// in light, which reads as a web page wrapped around an app rather than the
// app. These are --background from index.css (oklch(1 0 0) and
// oklch(0.145 0 0)) as hex, because theme-color support for oklch is patchier
// than for the stylesheet: on a phone the inset has no margin, so the header
// row that meets the browser bar is background, not sidebar.
//
// index.html ships one meta per OS scheme for the parse before any script, and
// both are then pointed at the console's *chosen* theme here and in the inline
// script there: an operator who picked dark on a light OS should not get a
// light bar over a dark page. Kept in sync with index.html; theme.test pins it.
export const THEME_COLOR = { light: '#ffffff', dark: '#0a0a0a' } as const

// Guarded for the same reason `storage()` is: this module is imported by the
// Toaster, so it is evaluated anywhere a view renders - including node, where
// `window` and `document` are not there at all. Every other export here already
// survived that; applyTheme was the one hole, and it sat on setTheme's happy
// path, so the hardening the rest of the module claimed was not actually true
// of the function an operator's click reaches.
export function applyTheme(theme: Theme): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  const dark = theme === 'dark' || (theme === 'system' && prefersDark)
  document.documentElement.classList.toggle('dark', dark)
  // Optional-called because the test doubles for `document` (and any non-dom
  // host) carry only documentElement; the class above is the part that matters.
  const metas = document.querySelectorAll?.('meta[name="theme-color"]') ?? []
  for (const meta of metas) meta.setAttribute('content', THEME_COLOR[dark ? 'dark' : 'light'])
  followSystem()
}

// `system` has to keep following the OS rather than latch to whatever it was at
// load. applyTheme was a one-shot: main.tsx called it once at startup and
// setTheme called it on a click, so an operator on `system` whose OS flipped at
// sunset kept this morning's class until they reloaded - and because
// useResolvedTheme *does* subscribe to the media query, the Toaster flipped
// while <html> did not. That is the same light-toasts-over-a-dark-app split this
// module was written to close, arriving from the other direction. It also took
// `color-scheme` with it, which index.css sets on `:root` and `.dark`: the
// scrollbars, caret and native selects the browser owns stayed on the old side.
//
// The listener lives here rather than in an effect in main.tsx because the class
// on <html> is not owned by any component, and an effect would tear it down on
// unmount and double-install under StrictMode. It reads `current` at fire time,
// not the theme it was installed with, so a preference changed since install is
// respected - and it re-reads window/document through applyTheme, so nothing is
// captured from the environment that existed when it was attached.
let following = false

function followSystem(): void {
  if (following) return
  const query = window.matchMedia?.('(prefers-color-scheme: dark)')
  if (typeof query?.addEventListener !== 'function') return
  following = true
  // Never removed: this is one listener for the life of the document, matching
  // the inline script in index.html that applies the same preference before
  // first paint. There is nothing to unsubscribe from - the alternative was an
  // effect, which is the bug described above.
  query.addEventListener('change', () => {
    if (current !== 'system') return
    applyTheme('system')
    // The preference has not changed, so the store's value is the same; but
    // anything that renders the *resolved* theme without going through
    // useResolvedTheme's own subscription would otherwise not hear about it.
    for (const listener of listeners) listener()
  })
}

// Whether the preference survived being written. The settings page reports the
// difference: a browser with storage blocked applies the theme for this session
// but cannot keep it, and silently forgetting is worse than saying so.
export function setTheme(theme: Theme): boolean {
  current = theme
  applyTheme(theme)
  let persisted = true
  try {
    storage()?.setItem(KEY, theme)
    persisted = storage() !== undefined
  } catch {
    persisted = false
  }
  for (const listener of listeners) listener()
  return persisted
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): Theme {
  return current
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, snapshot, () => 'dark' as Theme)
}

// The theme actually being painted, with `system` resolved against the OS. The
// Toaster needs the concrete one - sonner has no notion of "system" beyond
// re-reading the media query itself, which is exactly the drift we are closing.
export function useResolvedTheme(): 'light' | 'dark' {
  const theme = useTheme()
  const prefersDark = useSyncExternalStore(subscribePrefersDark, prefersDarkSnapshot, () => true)
  if (theme === 'system') return prefersDark ? 'dark' : 'light'
  return theme
}

// Module-scope rather than inline in the hook, and that is the point of them.
// useSyncExternalStore compares `subscribe` by identity, so an arrow written in
// the call was a new function on every render, and React tore down the
// media-query listener and attached a fresh one each time the Toaster rendered -
// which is every toast. A stable function subscribes once per mount.
function subscribePrefersDark(listener: () => void): () => void {
  const query = window.matchMedia?.('(prefers-color-scheme: dark)')
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}

// Guarded like applyTheme: useSyncExternalStore's third argument already covers
// a server render, but a browser-shaped environment without matchMedia (an
// older test dom) would reach this one and throw.
function prefersDarkSnapshot(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
}
