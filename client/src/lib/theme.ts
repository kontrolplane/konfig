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
  watchSystem(theme)
}

// `system` is a standing promise to follow the OS, not a one-time reading of
// it. applyTheme ran only at boot and on an explicit change, so an OS that
// flipped while the console was open left the `dark` class where it was - while
// the Toaster, which reads useResolvedTheme and *is* subscribed to the media
// query, moved. The app went on painting dark under light toasts, and the two
// halves of the theme system disagreed by construction rather than by accident.
//
// One listener at a time, torn down the moment the preference is no longer
// `system`: this is module state on a page an operator keeps open for days, so
// a listener per applyTheme call is a leak, and one left behind by a switch to
// `light` would keep overwriting their choice.
let unwatchSystem: (() => void) | undefined

function watchSystem(theme: Theme): void {
  unwatchSystem?.()
  unwatchSystem = undefined
  if (theme !== 'system') return
  // Guarded like the rest of the module: a browser-shaped environment without
  // matchMedia (an older test dom) reaches here, and losing the subscription is
  // a better outcome than throwing out of an operator's click.
  const query = window.matchMedia?.('(prefers-color-scheme: dark)')
  if (!query) return
  // Paints directly rather than calling applyTheme: the listener only exists
  // while `system` is the applied theme, so `dark` is exactly `query.matches`,
  // and going back through applyTheme would tear this listener down and rebuild
  // it in the middle of its own dispatch for no gain.
  const onChange = () => {
    document.documentElement.classList.toggle('dark', query.matches)
  }
  query.addEventListener('change', onChange)
  unwatchSystem = () => query.removeEventListener('change', onChange)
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
  const prefersDark = useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia?.('(prefers-color-scheme: dark)')
      query?.addEventListener('change', listener)
      return () => query?.removeEventListener('change', listener)
    },
    // Guarded like applyTheme: useSyncExternalStore's third argument already
    // covers a server render, but a browser-shaped environment without
    // matchMedia (an older test dom) would reach this one and throw.
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
    () => true,
  )
  if (theme === 'system') return prefersDark ? 'dark' : 'light'
  return theme
}
