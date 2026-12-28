import { describe, expect, it } from 'vitest'
import type { Reactor } from '@/lib/api/types'
import {
  actsOnNoAgent,
  deadPatternReason,
  isKnownAction,
  knownEvent,
  reactorEffect,
  reactorTarget,
  REACTOR_ACTIONS,
  targetLabel,
  unknownFunction,
  unrecognisedAction,
} from '@/features/reactors/reactor'

const reactor = (over: Partial<Reactor> = {}): Reactor =>
  ({
    id: 'r1',
    name: 'r',
    category: 'beacon',
    event: 'service_down',
    action: 'converge',
    ...over,
  }) as Reactor

// The wildcards, which must mirror the Go matcher: an empty category matches
// every event, an empty event matches every event in its category. Getting
// these wrong would flag every wildcard reactor as dead.
describe('knownEvent', () => {
  it('accepts an event konfig emits', () => {
    expect(knownEvent('beacon', 'service_down')).toBe(true)
    expect(knownEvent('config', 'sync_failed')).toBe(true)
  })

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

// The exact bug the example config repo shipped: the beacon emits `disk_high`,
// and two reactors watched `disk_low`. They parsed, synced, and never fired.
//
// The usual cause is the right event under the wrong category, so the message
// names where it actually lives rather than only saying "no".
describe('deadPatternReason', () => {
  it('says nothing about a reactor that can fire', () => {
    expect(deadPatternReason(reactor())).toBeNull()
    expect(deadPatternReason(reactor({ category: 'beacon', event: '' }))).toBeNull()
  })

  it('catches the disk_low bug the example repo carried', () => {
    const reason = deadPatternReason(reactor({ category: 'beacon', event: 'disk_low' }))
    expect(reason).toContain('disk_low')
    expect(reason).toContain('disk_high')
  })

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

// The mapping from `types.Reactor.Action` - a bare Go string on the wire - to
// what the console says a reactor will do. It is the one place in this feature
// where a default is dangerous rather than convenient.
//
// A reactor acts with nobody watching. If a newer controlplane sends an action
// this build has never heard of and the console prints "converge", it has told
// an operator that desired state will be re-applied across their fleet
// unattended - a claim about somebody's machines, made by a branch that fell
// through. Every case is pinned here, the unrecognised one included, because
// that is the case no type checker can reach: ReactorAction narrows the field,
// but the field itself is a string.
describe('the action mapping', () => {
  it('knows exactly the three actions konfig models', () => {
    expect(REACTOR_ACTIONS).toEqual(['converge', 'run', 'webhook'])
    expect(isKnownAction('converge')).toBe(true)
    expect(isKnownAction('run')).toBe(true)
    expect(isKnownAction('webhook')).toBe(true)
  })

  it('rejects an action konfig does not model, including the near misses', () => {
    // '' is what a reactor row with no action at all deserialises to, and
    // 'Converge' is the same word with the wrong case: neither is a reason to
    // guess at converge's behaviour.
    for (const action of ['', 'quarantine', 'Converge', 'converge ', 'toString'])
      expect(isKnownAction(action)).toBe(false)
  })

  it('maps each known action to its own effect', () => {
    expect(reactorEffect(reactor({ action: 'converge' }))).toEqual({ kind: 'converge' })
    expect(reactorEffect(reactor({ action: 'run', function: 'command' }))).toEqual({
      kind: 'run',
      function: 'command',
    })
    expect(
      reactorEffect(reactor({ action: 'webhook', webhook_url: 'https://hooks.example/x' })),
    ).toEqual({ kind: 'webhook', url: 'https://hooks.example/x' })
  })

  // The assertion this file exists for. Not "it returns something" - that an
  // unrecognised action is never described as one of the three the console can
  // describe, at every surface that words the effect.
  it('carries an unrecognised action through as itself and never as converge', () => {
    const effect = reactorEffect(reactor({ action: 'quarantine' }))

    expect(effect).toEqual({ kind: 'unknown', action: 'quarantine' })
    expect(effect.kind).not.toBe('converge')
    expect(unrecognisedAction(reactor({ action: 'quarantine' }))).toContain('quarantine')
    // And it names what the console *does* know, so the operator can tell a typo
    // from a controlplane this build is older than.
    expect(unrecognisedAction(reactor({ action: 'quarantine' }))).toContain(
      'converge, run, webhook',
    )
  })

  it('says nothing about an action it recognises', () => {
    for (const action of REACTOR_ACTIONS) expect(unrecognisedAction(reactor({ action }))).toBeNull()
  })

  // A missing function or url is a declared action with a hole in it, which is
  // not the same fact as an action the console cannot name. Both reach
  // reactorTarget as the empty string, so the effect kind is what tells them
  // apart - and the views word all four separately off it.
  it('keeps an incomplete action apart from an unrecognised one', () => {
    expect(reactorEffect(reactor({ action: 'run', function: undefined }))).toEqual({
      kind: 'run',
      function: '',
    })
    expect(reactorEffect(reactor({ action: 'webhook', webhook_url: undefined }))).toEqual({
      kind: 'webhook',
      url: '',
    })
    expect(reactorTarget(reactor({ action: 'run' }))).toBe('')
    expect(reactorTarget(reactor({ action: 'converge' }))).toBe('')
    expect(reactorTarget(reactor({ action: 'quarantine' }))).toBe('')
  })

  // The target row's label, which is the other total mapping: a row labelled
  // "converges" beside an action the console does not understand would be the
  // same lie in the card that the chain used to tell in the diagram.
  it('labels the target row per action, and promises nothing for an unknown one', () => {
    expect(targetLabel('converge')).toBe('converges')
    expect(targetLabel('run')).toBe('function')
    expect(targetLabel('webhook')).toBe('webhook url')
    expect(targetLabel('quarantine')).toBe('target')
    expect(targetLabel('quarantine')).not.toBe('converges')
  })
})

// An org-scoped event carries no agent id, so a converge or a run watching one
// has nothing to land on. The check used to be `action !== 'webhook'`, which
// swept an unrecognised action in with the two agent-scoped ones - and the page
// then told the operator "this quarantine has nothing to act on", which is a
// claim about what an action does, made about an action the console cannot
// describe.
describe('actsOnNoAgent', () => {
  it('flags a converge or run on an org-scoped category', () => {
    expect(actsOnNoAgent(reactor({ action: 'converge', category: 'config' }))).toBe(true)
    expect(actsOnNoAgent(reactor({ action: 'run', category: 'schedule' }))).toBe(true)
    expect(actsOnNoAgent(reactor({ action: 'converge', category: 'orchestration' }))).toBe(true)
  })

  it('leaves an agent-scoped category alone', () => {
    expect(actsOnNoAgent(reactor({ action: 'converge', category: 'beacon' }))).toBe(false)
    expect(actsOnNoAgent(reactor({ action: 'converge', category: 'agent' }))).toBe(false)
  })

  it('says nothing about a webhook, which needs no agent', () => {
    expect(actsOnNoAgent(reactor({ action: 'webhook', category: 'config' }))).toBe(false)
  })

  it('says nothing about an action whose agent needs it cannot know', () => {
    expect(actsOnNoAgent(reactor({ action: 'quarantine', category: 'config' }))).toBe(false)
  })
})

// The catalogue checks read Set and Map views of the catalogue rather than the
// object itself, and the object form had a hole: `in` walks the prototype
// chain, so a category spelled like an Object.prototype key read as one konfig
// emits, and the reason sentence then tried to join a function.
describe('catalogue lookups', () => {
  it('does not mistake a prototype key for a category', () => {
    const odd = reactor({ category: 'constructor', event: '' })
    expect(knownEvent('constructor', '')).toBe(false)
    expect(deadPatternReason(odd)).toMatch(/konfig emits no "constructor" events/)
  })
})
