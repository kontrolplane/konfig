import { describe, expect, it } from 'vitest'
import type { Reactor } from '@/lib/api/types'
import { deadPatternReason, knownEvent, unknownFunction } from '@/features/reactors/reactor'

const reactor = (over: Partial<Reactor> = {}): Reactor =>
  ({
    id: 'r1',
    name: 'r',
    category: 'beacon',
    event: 'service_down',
    action: 'converge',
    ...over,
  }) as Reactor

describe('knownEvent', () => {
  it('accepts an event konfig emits', () => {
    expect(knownEvent('beacon', 'service_down')).toBe(true)
    expect(knownEvent('config', 'sync_failed')).toBe(true)
  })

  // The wildcards, which must mirror the Go matcher: an empty category matches
  // every event, an empty event matches every event in its category. Getting
  // these wrong would flag every wildcard reactor as dead.
  it('treats an empty field as a wildcard', () => {
    expect(knownEvent('', '')).toBe(true)
    expect(knownEvent('beacon', '')).toBe(true)
    expect(knownEvent('', 'service_down')).toBe(true)
    expect(knownEvent('nonsense', '')).toBe(false)
    expect(knownEvent('', 'nonsense')).toBe(false)
  })

  it('rejects an event konfig never emits', () => {
    expect(knownEvent('beacon', 'disk_low')).toBe(false)
  })
})

describe('deadPatternReason', () => {
  it('says nothing about a reactor that can fire', () => {
    expect(deadPatternReason(reactor())).toBeNull()
    expect(deadPatternReason(reactor({ category: 'beacon', event: '' }))).toBeNull()
  })

  // The exact bug the example config repo shipped: the beacon emits `disk_high`,
  // and two reactors watched `disk_low`. They parsed, synced, and never fired.
  it('catches the disk_low bug the example repo carried', () => {
    const reason = deadPatternReason(reactor({ category: 'beacon', event: 'disk_low' }))
    expect(reason).toContain('disk_low')
    expect(reason).toContain('disk_high')
  })

  // The usual cause is the right event under the wrong category, so the message
  // names where it actually lives rather than only saying "no".
  it('points at the category the event really lives under', () => {
    const reason = deadPatternReason(reactor({ category: 'agent', event: 'sync_failed' }))
    expect(reason).toContain('config')
  })

  it('lists the categories when the category itself is invented', () => {
    const reason = deadPatternReason(reactor({ category: 'nonsense', event: 'whatever' }))
    expect(reason).toContain('beacon')
    expect(reason).toContain('config')
  })
})

describe('unknownFunction', () => {
  it('says nothing about a converge or webhook reactor', () => {
    expect(unknownFunction(reactor({ action: 'converge' }))).toBeNull()
    expect(unknownFunction(reactor({ action: 'webhook', webhook_url: 'https://x' }))).toBeNull()
  })

  it('accepts a real function', () => {
    expect(unknownFunction(reactor({ action: 'run', function: 'command' }))).toBeNull()
  })

  it('catches a function konfig cannot dispatch', () => {
    const reason = unknownFunction(reactor({ action: 'run', function: 'restart' }))
    expect(reason).toContain('restart')
    expect(reason).toContain('converge')
  })
})
