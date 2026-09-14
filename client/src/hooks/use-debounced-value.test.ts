import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The timer *is* the hook, so the reading worth a test is not what it returns
// once - it is whether the previous timer was cleared. A fast typist otherwise
// leaves one live timer per keystroke, each still holding a closure over a
// component that may be gone.
//
// §10's usual renderer cannot see that: `renderToStaticMarkup` never runs an
// effect, and there is no jsdom and no @testing-library here, so a hook
// rendered the way everything else in this repo renders can only ever be
// observed at its first render. So react's two hooks are stood in for instead -
// a dispatcher small enough to read, with mount, re-render, effect flush and
// unmount, and nothing else. The module namespace is not configurable in ESM,
// so `vi.mock` is the only way in (lib/theme.test.tsx does the same for
// useSyncExternalStore).
const dispatcher = vi.hoisted(() => {
  interface StateSlot {
    value: unknown
  }
  interface EffectSlot {
    deps?: unknown[]
    cleanup?: () => void
  }

  const frame = {
    states: [] as StateSlot[],
    effects: [] as EffectSlot[],
    queue: [] as (() => void)[],
    stateCursor: 0,
    effectCursor: 0,
    // Set by mount(): a state change re-runs the hook body, which is what a
    // renderer would do and what makes the settled value observable.
    rerender: null as null | (() => void),
  }

  const reset = () => {
    frame.states = []
    frame.effects = []
    frame.queue = []
    frame.stateCursor = 0
    frame.effectCursor = 0
    frame.rerender = null
  }

  const useState = (initial: unknown) => {
    const slot = (frame.states[frame.stateCursor++] ??= {
      value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
    })
    const set = (next: unknown) => {
      const value =
        typeof next === 'function' ? (next as (previous: unknown) => unknown)(slot.value) : next
      // React bails out of a render for an identical update; so does this, or a
      // hook that sets its state to what it already holds would loop here and
      // not in the browser.
      if (Object.is(value, slot.value)) return
      slot.value = value
      frame.rerender?.()
    }
    return [slot.value, set]
  }

  const useEffect = (create: () => void | (() => void), deps?: unknown[]) => {
    const slot = (frame.effects[frame.effectCursor++] ??= {})
    const unchanged =
      slot.deps !== undefined &&
      deps !== undefined &&
      deps.length === slot.deps.length &&
      deps.every((dep, index) => Object.is(dep, slot.deps?.[index]))
    slot.deps = deps ?? []
    if (unchanged) return
    frame.queue.push(() => {
      slot.cleanup?.()
      slot.cleanup = create() ?? undefined
    })
  }

  return { frame, reset, useState, useEffect }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: dispatcher.useState, useEffect: dispatcher.useEffect }
})

const { useDebouncedValue, useDebouncedValueWithStatus } = await import('./use-debounced-value')

interface Mounted<T> {
  // Every reading the hook has produced, oldest first.
  readings: T[]
  latest: () => T
  // Hand the hook a new input, the way a re-render with a new prop would.
  update: (next: unknown) => void
  unmount: () => void
}

function mount<T>(body: (input: unknown) => T, initial: unknown): Mounted<T> {
  const readings: T[] = []
  let input = initial

  const render = () => {
    dispatcher.frame.stateCursor = 0
    dispatcher.frame.effectCursor = 0
    readings.push(body(input))
    const queue = dispatcher.frame.queue
    dispatcher.frame.queue = []
    for (const effect of queue) effect()
  }

  dispatcher.frame.rerender = render
  render()

  return {
    readings,
    latest: () => readings[readings.length - 1],
    update: (next) => {
      input = next
      render()
    },
    unmount: () => {
      for (const slot of dispatcher.frame.effects) slot.cleanup?.()
    },
  }
}

beforeEach(() => {
  dispatcher.reset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useDebouncedValue', () => {
  // §1: a query keyed on this must not spend its first 300ms fetching the
  // unfiltered list. A hook that started at `undefined`, or that waited out one
  // delay before answering, is a skeleton on arrival for a page that had
  // nothing at all to wait for.
  it('answers the value as given on the first render', () => {
    const hook = mount((value) => useDebouncedValue(value as string), 'agent-01')

    expect(hook.latest()).toBe('agent-01')
    // And it arms nothing, because there is nothing to wait for. The version
    // this replaced scheduled a set-to-itself on every mount.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds the previous value until the new one has settled', () => {
    const hook = mount((value) => useDebouncedValue(value as string), 'a')

    hook.update('ab')
    expect(hook.latest()).toBe('a')

    vi.advanceTimersByTime(299)
    expect(hook.latest()).toBe('a')

    vi.advanceTimersByTime(1)
    expect(hook.latest()).toBe('ab')
    expect(vi.getTimerCount()).toBe(0)
  })

  // The leak this hook exists to avoid, and the one a bespoke `setTimeout` at a
  // call site gets wrong: without the cleanup, eight keystrokes inside one
  // delay leave eight live timers and eight setStates, landing in whatever
  // order the browser felt like.
  it('keeps exactly one timer alive however fast the value changes', () => {
    const hook = mount((value) => useDebouncedValue(value as string), '')

    for (const value of ['a', 'ag', 'age', 'agen', 'agent']) {
      hook.update(value)
      vi.advanceTimersByTime(50)
      expect(vi.getTimerCount()).toBe(1)
    }

    // And the one that lands is the last one typed, not the first one armed.
    vi.advanceTimersByTime(300)
    expect(hook.latest()).toBe('agent')
    expect(hook.readings).not.toContain('age')
  })

  it('clears the pending timer on unmount', () => {
    const hook = mount((value) => useDebouncedValue(value as string), 'a')

    hook.update('ab')
    expect(vi.getTimerCount()).toBe(1)

    hook.unmount()
    expect(vi.getTimerCount()).toBe(0)

    // Nothing arrives afterwards: the setState that would have fired into an
    // unmounted component never runs.
    const before = hook.readings.length
    vi.advanceTimersByTime(1000)
    expect(hook.readings.length).toBe(before)
  })

  it('takes the delay as a parameter and defaults to 300ms', () => {
    const slow = mount((value) => useDebouncedValue(value as string, 1000), 'a')
    slow.update('ab')
    vi.advanceTimersByTime(999)
    expect(slow.latest()).toBe('a')
    vi.advanceTimersByTime(1)
    expect(slow.latest()).toBe('ab')

    dispatcher.reset()

    const standard = mount((value) => useDebouncedValue(value as string), 'a')
    standard.update('ab')
    vi.advanceTimersByTime(300)
    expect(standard.latest()).toBe('ab')
  })

  // Typing a character and deleting it again inside one delay is not a change,
  // and it must not leave a timer behind that fires a redundant setState later.
  it('disarms when the value comes back to what it already held', () => {
    const hook = mount((value) => useDebouncedValue(value as string), 'a')

    hook.update('ab')
    expect(vi.getTimerCount()).toBe(1)

    hook.update('a')
    expect(vi.getTimerCount()).toBe(0)
    expect(hook.latest()).toBe('a')
  })

  // StrictMode mounts every effect twice: create, destroy, create. The count is
  // the assertion - a hook that armed on create without clearing on destroy
  // would sit at two here and fire twice in development only.
  it('survives an effect being mounted twice', () => {
    const hook = mount((value) => useDebouncedValue(value as string), 'a')
    hook.update('ab')

    for (const slot of dispatcher.frame.effects) {
      slot.cleanup?.()
      slot.cleanup = undefined
    }
    expect(vi.getTimerCount()).toBe(0)

    hook.update('abc')
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(300)
    expect(hook.latest()).toBe('abc')
  })
})

describe('useDebouncedValueWithStatus', () => {
  // §1's background-activity marker wants an honest answer during the pause,
  // and `isFetching` cannot give one: for those 300ms the query has not been
  // re-keyed yet, so nothing is fetching while the table shows results for a
  // filter the operator has already typed past.
  it('reports the pause, and only the pause', () => {
    const hook = mount((value) => useDebouncedValueWithStatus(value as string), 'a')

    expect(hook.latest()).toEqual(['a', false])

    hook.update('ab')
    expect(hook.latest()).toEqual(['a', true])

    vi.advanceTimersByTime(300)
    expect(hook.latest()).toEqual(['ab', false])
  })

  it('is the same debounce useDebouncedValue delegates to', () => {
    const hook = mount((value) => useDebouncedValueWithStatus(value as number, 500), 1)

    hook.update(2)
    vi.advanceTimersByTime(499)
    expect(hook.latest()).toEqual([1, true])
    vi.advanceTimersByTime(1)
    expect(hook.latest()).toEqual([2, false])
  })
})
