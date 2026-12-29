import { useSyncExternalStore } from 'react'

// The viewport width the navigation switches on, in px.
//
// It has to be *Tailwind's* `md`, because the switch is shared: ui/sidebar.tsx
// renders the desktop rail with `hidden md:block` and asks this hook whether to
// render the mobile sheet instead. Where the two disagree the operator gets
// both navigations or - the direction that actually happened - neither, which
// is a console with no way out of the page it is on.
//
// Tailwind v4's `md` is `min-width: 48rem`, and rem in a media query always
// resolves against the browser's initial 16px: never against the 90% root
// font-size `index.css` sets (index.css makes the same point from the other
// side, where it explains why moving the root does not shift breakpoints). So
// 48 x 16 = 768, and this px literal stays right while the document's own rem
// does not equal 16px.
export const MOBILE_BREAKPOINT = 768

// The query is the *desktop* one, read negated, rather than a `max-width` one
// pixel below the breakpoint. `(max-width: 767px)` is false at a viewport of
// 767.5 - which is what a fractional device pixel ratio or a dragged window
// edge gives you - and `(min-width: 768px)` is false there too, so the hook
// said desktop while the CSS said mobile and both navigations hid. The exact
// complement of the query Tailwind emits cannot have a gap in it.
const DESKTOP_QUERY = `(min-width: ${MOBILE_BREAKPOINT}px)`

// Deliberately not created at module evaluation: this module is imported by the
// sidebar, which is imported by the layout, which is imported by every view test
// - and those run with no `window` at all, so a `matchMedia` call at import
// would throw before a single test rendered.
//
// It is created lazily and then reused, though. React calls the snapshot on
// every render of every consumer (and twice in development, to check it is
// stable), and each `matchMedia` call parses the query and allocates a fresh
// MediaQueryList for an answer the one already held keeps live. Keyed on the
// `matchMedia` function itself rather than cached once: a test, or anything
// else that swaps the global, gets a list from the function now installed
// instead of one from an environment that no longer exists.
let cachedFor: Window['matchMedia'] | null = null
let cachedList: MediaQueryList | null = null

function media(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  if (cachedFor !== window.matchMedia || !cachedList) {
    cachedFor = window.matchMedia
    cachedList = window.matchMedia(DESKTOP_QUERY)
  }
  return cachedList
}

// useSyncExternalStore rather than useState + useEffect, which is what this was:
// that version seeded `undefined`, so the first render of a phone said desktop
// and the sidebar rendered the rail it was about to throw away. The subscription
// form reads the real answer during the first render instead, and React owns the
// unsubscribe - including under StrictMode, which mounts and unmounts it twice.
//
// The old version also asked two different questions: it subscribed to a media
// query but read `window.innerWidth`. Those disagree by the scrollbar width in
// Chrome, so at a window whose viewport is 767 but whose innerWidth is 782 the
// listener fired and then reported the wrong side of the breakpoint.
function subscribe(onStoreChange: () => void): () => void {
  const mql = media()
  if (!mql) return () => {}
  mql.addEventListener('change', onStoreChange)
  return () => mql.removeEventListener('change', onStoreChange)
}

function snapshot(): boolean {
  const mql = media()
  return mql ? !mql.matches : false
}

// No DOM, and therefore no viewport to measure: `renderToStaticMarkup` is how
// every test in this repo renders, and React requires this third argument for
// it. Desktop is the assumption, because it is the layout the static markup is
// written against and the one a `matchMedia`-less environment is least likely
// to be.
function serverSnapshot(): boolean {
  return false
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot)
}
