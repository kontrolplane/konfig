import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getTick, subscribeTick, TICK_PERIOD } from './tick'

// The shared clock behind every relative timestamp. What it promises is one
// interval for the whole document, alive only while something listens: a timer
// per row on a thousand-row fleet list, or a timer that outlives the page that
// started it, are the two failures it exists to rule out.

describe('the shared tick', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('notifies every subscriber from one interval', () => {
    const a = vi.fn()
    const b = vi.fn()
    const before = vi.getTimerCount()

    const offA = subscribeTick(a)
    const offB = subscribeTick(b)
    // Two subscribers, one timer.
    expect(vi.getTimerCount()).toBe(before + 1)

    const start = getTick()
    vi.advanceTimersByTime(TICK_PERIOD)

    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(getTick()).toBe(start + 1)

    offA()
    offB()
  })

  it('stops the interval once the last subscriber leaves', () => {
    const before = vi.getTimerCount()
    const listener = vi.fn()

    const off = subscribeTick(listener)
    expect(vi.getTimerCount()).toBe(before + 1)

    off()
    expect(vi.getTimerCount()).toBe(before)

    vi.advanceTimersByTime(TICK_PERIOD * 3)
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps ticking for the subscribers that remain', () => {
    const stays = vi.fn()
    const leaves = vi.fn()

    const offStays = subscribeTick(stays)
    const offLeaves = subscribeTick(leaves)
    offLeaves()

    vi.advanceTimersByTime(TICK_PERIOD)
    expect(stays).toHaveBeenCalledTimes(1)
    expect(leaves).not.toHaveBeenCalled()

    offStays()
  })
})
