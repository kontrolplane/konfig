import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// This hook decides which navigation the console renders, and ui/sidebar.tsx
// decides the same thing again in CSS (`hidden md:block`). Where the two
// disagree the operator gets both navigations or - the direction that actually
// happened at a fractional viewport width - neither, which is a page with no
// way off it. So the assertions here are about *agreement with Tailwind's md*,
// not about a number this file picked.
//
// `renderToStaticMarkup` takes useSyncExternalStore's third argument, the
// no-DOM fallback, so rendering the way the rest of the repo renders would
// never read a media query at all. react's hook is stood in for so the client
// snapshot and the subscription are what get exercised; the module namespace is
// not configurable in ESM, so vi.mock is the only way in (lib/theme.test.tsx
// does the same).
const store = vi.hoisted(() => ({
  subscribe: undefined as undefined | ((onStoreChange: () => void) => () => void),
  // When set, the fallback is read instead of the live one - which is what a
  // real renderToStaticMarkup does, and worth asserting separately.
  useFallback: false,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore: (
      subscribe: (onStoreChange: () => void) => () => void,
      snapshot: () => unknown,
      fallback?: () => unknown,
    ) => {
      store.subscribe = subscribe
      return store.useFallback ? fallback?.() : snapshot()
    },
  }
})

const { MOBILE_BREAKPOINT, useIsMobile } = await import('./use-mobile')

interface Registration {
  type: string
  handler: () => void
}

// A matchMedia that answers the query it is actually given, rather than one
// that has been told what to say: the point is that the hook asks the right
// question, so a stub that ignores the query would assert nothing.
function stubWindow(viewport: number) {
  const asked: string[] = []
  const registered: Registration[] = []

  const matchMedia = (query: string) => {
    asked.push(query)
    const min = Number(/min-width:\s*([\d.]+)px/.exec(query)?.[1] ?? Number.NaN)
    const max = Number(/max-width:\s*([\d.]+)px/.exec(query)?.[1] ?? Number.NaN)
    const matches = Number.isFinite(min) ? viewport >= min : viewport <= max
    return {
      matches,
      addEventListener: (type: string, handler: () => void) => registered.push({ type, handler }),
      removeEventListener: (type: string, handler: () => void) => {
        const index = registered.findIndex((it) => it.type === type && it.handler === handler)
        if (index >= 0) registered.splice(index, 1)
      },
    }
  }

  Object.defineProperty(globalThis, 'window', { value: { matchMedia }, configurable: true })
  return { asked, registered }
}

function noWindow() {
  Reflect.deleteProperty(globalThis as never, 'window')
}

function Probe() {
  return <p>{useIsMobile() ? 'mobile' : 'desktop'}</p>
}

function read(): string {
  return renderToStaticMarkup(<Probe />).replace(/<[^>]+>/g, '')
}

afterEach(() => {
  noWindow()
  store.subscribe = undefined
  store.useFallback = false
})

describe('useIsMobile', () => {
  // Tailwind v4's `md` is `min-width: 48rem`, and rem in a media query always
  // resolves against the browser's initial 16px - never against the 90% root
  // font-size index.css sets. 48 x 16 = 768. If this ever has to change, the
  // CSS the sidebar uses has to change with it in the same commit.
  it("switches at Tailwind's md breakpoint, in px", () => {
    expect(MOBILE_BREAKPOINT).toBe(768)

    const { asked } = stubWindow(1280)
    read()

    // The desktop query, read negated - not a max-width one pixel below it.
    expect(asked).toContain('(min-width: 768px)')
  })

  it.each([
    [375, 'mobile'],
    [767, 'mobile'],
    [768, 'desktop'],
    [1280, 'desktop'],
    [2560, 'desktop'],
  ])('reads %ipx as %s, the same side md does', (viewport, expected) => {
    stubWindow(viewport)
    expect(read()).toBe(expected)
  })

  // The gap the previous `(max-width: 767px)` left. A fractional viewport is
  // what a scaled display or a dragged window edge gives you, and at 767.5 both
  // `max-width: 767px` and `min-width: 768px` were false - so the hook said
  // desktop while the CSS, keyed on the same `min-width: 768px`, said mobile,
  // and the console rendered no navigation at all.
  it('has no gap at a fractional viewport width', () => {
    stubWindow(767.5)
    expect(read()).toBe('mobile')
  })

  // §10: distinct readings, not a string that happens to be absent. A hook that
  // threw would render as '' and satisfy a `not.toContain` on either word.
  it('reads differently on a phone and on a laptop', () => {
    stubWindow(375)
    const phone = read()
    stubWindow(1280)
    const laptop = read()

    expect(phone).not.toBe(laptop)
    expect(phone).toBe('mobile')
    expect(laptop).toBe('desktop')
  })

  // React reads the snapshot on every render of every consumer. The list the
  // first read created stays live, so asking matchMedia again only re-parses
  // the query and allocates another one.
  it('asks matchMedia once and reuses the list across renders', () => {
    const { asked } = stubWindow(375)
    read()
    read()
    read()
    expect(asked).toEqual(['(min-width: 768px)'])
  })

  // No jsdom, so this is the environment every other test in the repo renders
  // in. It must not throw, and it must not guess mobile - the static markup is
  // written against the desktop layout.
  it('renders with no window at all', () => {
    noWindow()
    expect(() => read()).not.toThrow()
    expect(read()).toBe('desktop')
  })

  it('renders when window exists but matchMedia does not', () => {
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true })
    expect(() => read()).not.toThrow()
    expect(read()).toBe('desktop')
  })

  it('answers desktop through the no-DOM fallback react asks for on the server', () => {
    store.useFallback = true
    stubWindow(375)
    expect(read()).toBe('desktop')
  })
})

describe('the subscription', () => {
  // §9: any subscription must be torn down in the effect's cleanup and survive
  // StrictMode's double invoke. The listener count is the assertion - a
  // teardown that removed a different handler than it added would leave one
  // behind per mount, and the sidebar mounts on every route change.
  it('unsubscribes exactly what it subscribed', () => {
    const { registered } = stubWindow(375)
    read()

    const unsubscribe = store.subscribe?.(() => {})
    expect(registered).toHaveLength(1)
    expect(registered[0].type).toBe('change')

    unsubscribe?.()
    expect(registered).toHaveLength(0)
  })

  it('leaves nothing behind over repeated subscribe/unsubscribe cycles', () => {
    const { registered } = stubWindow(375)
    read()

    const cleanups = [store.subscribe?.(() => {}), store.subscribe?.(() => {})]
    expect(registered).toHaveLength(2)
    for (const cleanup of cleanups) cleanup?.()
    expect(registered).toHaveLength(0)
  })

  // Subscribing with nothing to subscribe to has to be a no-op rather than a
  // throw: the cleanup React gets back is called either way.
  it('is a safe no-op with no matchMedia', () => {
    noWindow()
    read()

    const unsubscribe = store.subscribe?.(() => {})
    expect(unsubscribe).toBeTypeOf('function')
    expect(() => unsubscribe?.()).not.toThrow()
  })
})
