import { useSyncExternalStore } from 'react'

// Whether hover tooltips are shown, persisted per-browser in localStorage the
// way the theme preference is.
//
// This is an external store rather than a context because the component that
// has to read it is the Tooltip primitive itself, which is used in ~40 places
// and would otherwise need the preference threaded to every one of them. A
// store lets the primitive subscribe on its own, so a call site opts in to the
// preference simply by being a Tooltip.
export type TooltipPreference = 'on' | 'off'

const KEY = 'tooltips'

// The method is feature-detected rather than the object, and the whole thing is
// wrapped: this module is imported by the Tooltip primitive, so it is evaluated
// anywhere a view is rendered - including node, where `localStorage` exists as a
// global but is not a working Storage, and Safari private mode, where reading it
// throws outright. A preference is not worth taking the console down for.
function storage(): Storage | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    if (typeof localStorage.getItem !== 'function') return undefined
    return localStorage
  } catch {
    return undefined
  }
}

function read(): TooltipPreference {
  return storage()?.getItem(KEY) === 'off' ? 'off' : 'on'
}

let current: TooltipPreference = read()
const listeners = new Set<() => void>()

export function getTooltipPreference(): TooltipPreference {
  return current
}

// Returns whether the preference actually persisted, matching setTheme. The
// settings page reports the difference: with storage blocked the toggle applies
// for this session but is gone on reload, and silently forgetting is worse than
// saying so. Without a return value the call site had to read the key back
// itself to find out.
export function setTooltipPreference(next: TooltipPreference): boolean {
  current = next
  let persisted = true
  try {
    const store = storage()
    store?.setItem(KEY, next)
    persisted = store !== undefined
  } catch {
    // A full or blocked quota loses the preference on reload, which is a better
    // outcome than the toggle throwing under the operator's click.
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

function snapshot(): boolean {
  return current === 'on'
}

// Server snapshot is `true` so static rendering matches the default and the
// markup does not depend on a browser API that is not there.
export function useTooltipsEnabled(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true)
}
