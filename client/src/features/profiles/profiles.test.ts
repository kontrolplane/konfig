import { describe, expect, it } from 'vitest'
import { argDisplay, dryRunPhase, includeIssues, taskInFlight } from './profiles'
import type { Include, Module } from '@/lib/api/types'

const module = (parameters: Module['parameters']): Module => ({
  id: 'firewall',
  name: 'firewall',
  document: '',
  parameters,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
})

const include = (args: Include['args']): Include => ({ module: 'firewall', args })

describe('includeIssues', () => {
  it('flags a module the organisation does not have', () => {
    const issues = includeIssues(include({}), undefined)
    expect(issues).toEqual([
      { kind: 'unknown-module', detail: 'no module named firewall in this organisation' },
    ])
  })

  // Neither the parse nor the converge fails on this: renderInclude seeds
  // params with each parameter's default, so an unsupplied one renders as an
  // empty string on the host. Saying so here is the only warning there is.
  it('flags a parameter with no default that the include does not supply', () => {
    const issues = includeIssues(
      include({ tcp_ports: '22' }),
      module([{ name: 'tcp_ports' }, { name: 'zone' }]),
    )
    expect(issues).toEqual([{ kind: 'missing-arg', detail: 'zone is required and unset' }])
  })

  // The distinction only exists because ModuleParameter.Default is a pointer in
  // Go: `default = ""` reaches the console as "", an absent default as
  // undefined. Collapsed, every optional-and-empty parameter reads as a typo.
  it('treats a declared empty default as optional, not as a missing argument', () => {
    const issues = includeIssues(include({}), module([{ name: 'udp_ports', default: '' }]))
    expect(issues).toEqual([])
  })

  it('flags an argument the module does not declare', () => {
    const issues = includeIssues(
      include({ protocol: 'tcp' }),
      module([{ name: 'tcp_ports', default: '22' }]),
    )
    expect(issues).toEqual([
      { kind: 'unknown-arg', detail: 'protocol is not a parameter of firewall' },
    ])
  })

  it('reports both kinds together, and nothing when the include is complete', () => {
    const parameters = [{ name: 'tcp_ports' }, { name: 'udp_ports', default: '' }]
    expect(includeIssues(include({ typo: 'x' }), module(parameters))).toHaveLength(2)
    expect(includeIssues(include({ tcp_ports: '22' }), module(parameters))).toEqual([])
  })
})

// A required parameter whose name collides with something on Object's
// prototype. `parameter.name in args` answered true for every one of these
// against an include that supplies nothing, so the console withheld the only
// warning there is before the parameter renders empty on the host. These names
// are not hypothetical in a config repo - `constructor` is a plausible
// parameter of a build module, and an operator has no reason to expect the
// console to treat it differently from `zone`.
describe('a parameter named after something on Object.prototype', () => {
  it.each(['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__'])(
    'is still reported as missing when the include does not supply %s',
    (name) => {
      const issues = includeIssues(include({}), module([{ name }]))

      expect(issues).toEqual([{ kind: 'missing-arg', detail: `${name} is required and unset` }])
    },
  )

  // The other direction, so the fix cannot be "always report it": an include
  // that does supply the argument is complete. `__proto__` is built through
  // JSON.parse rather than an object literal, because `{ __proto__: 'x' }` sets
  // the prototype instead of creating a key - json parsing is what the wire
  // does, and it makes the key an ordinary own property.
  it('is satisfied by an include that supplies it', () => {
    expect(includeIssues(include({ toString: 'x' }), module([{ name: 'toString' }]))).toEqual([])
    expect(
      includeIssues(include(JSON.parse('{"__proto__":"x"}')), module([{ name: '__proto__' }])),
    ).toEqual([])
  })
})

// argDisplay: the falsy-override case, which is the one this page cannot get
// wrong. An operator who overrides a module parameter with nothing has made a
// decision, and the host acts on it; a row that renders blank tells them the
// opposite - that the parameter is unset and the module's default applies.
describe('rendering one include argument', () => {
  it('passes an ordinary value through untouched', () => {
    expect(argDisplay('443')).toEqual({ text: '443', quoted: true })
    expect(argDisplay('Web-01.EU')).toEqual({ text: 'Web-01.EU', quoted: true })
  })

  // The whole point. Each of these rendered as blank space beside the key.
  it.each([
    ['an explicitly empty string', '', '(empty)'],
    ['a single space', ' ', '(1 whitespace character)'],
    ['an indent', '  ', '(2 whitespace characters)'],
    ['a null from a nil map entry', null, '(no value)'],
    ['an absent value', undefined, '(no value)'],
  ])('describes %s rather than rendering nothing', (_label, raw, text) => {
    const shown = argDisplay(raw)

    expect(shown).toEqual({ text, quoted: false })
    // The promise the callers rely on, stated on its own: there is always
    // something to put in the cell.
    expect(shown.text).not.toBe('')
  })

  // `false` is the case the brief for this page is named after. React renders a
  // boolean child as nothing at all, so `enabled = false` reaching the console
  // as a json boolean showed the operator an empty cell - and the row above it
  // still showed the module's `enabled = true` default. That is the console
  // reporting the opposite of what the machine will get.
  it.each([
    ['false', false, 'false'],
    ['true', true, 'true'],
    ['zero', 0, '0'],
    ['a negative number', -1, '-1'],
  ])('quotes %s as the text the host will template in', (_label, raw, text) => {
    expect(argDisplay(raw)).toEqual({ text, quoted: true })
  })

  // Not an argument value at all. `String(raw)` was the obvious alternative and
  // renders "[object Object]", which reads as a literal somebody typed.
  it('describes a value that is not text', () => {
    expect(argDisplay({ port: 443 })).toEqual({ text: '{"port":443}', quoted: false })
    expect(argDisplay([1, 2])).toEqual({ text: '[1,2]', quoted: false })
  })

  it('survives a value that cannot be serialised', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    expect(argDisplay(cyclic)).toEqual({ text: '(could not be read)', quoted: false })
    // JSON.stringify returns undefined rather than throwing for a function, so
    // the nullish branch has to catch that too or the cell renders "undefined".
    expect(argDisplay(() => 1)).toEqual({ text: '(not text)', quoted: false })
  })
})

// The dry-run polling predicate. A denylist of the terminal statuses read an
// unknown one as "still running", so the dialog asked the controlplane for the
// same task every second for as long as it stayed open.
describe('whether a dry-run task is still in flight', () => {
  it('is in flight only while pending or running', () => {
    expect(taskInFlight('pending')).toBe(true)
    expect(taskInFlight('running')).toBe(true)
    expect(taskInFlight('completed')).toBe(false)
    expect(taskInFlight('failed')).toBe(false)
  })

  // An agent upgrades on its own schedule, so a terminal status this build has
  // never seen is the expected case rather than the impossible one. It has to
  // stop the poll: the report is already final, and dryrun.ts counts it as
  // returned-but-unreadable, which is the honest reading.
  it('treats a status this build does not know as finished, not as running', () => {
    expect(taskInFlight('cancelled')).toBe(false)
    expect(taskInFlight('timed_out')).toBe(false)
    expect(taskInFlight('')).toBe(false)
  })
})

// The dialog's five readings. The order is the assertion: each of these inputs
// is reachable and only one branch may claim it.
describe('which reading a fleet dry run is showing', () => {
  it('is starting while the fan-out request is in flight', () => {
    expect(dryRunPhase({ starting: true, failed: false, agents: 0, returned: 0 })).toBe('starting')
  })

  // The bug. A failed POST answers with no agents, so with the count checked
  // first the dialog said "no online agent matches this profile" - a statement
  // about the operator's selector, on the evidence of a request that never
  // arrived. It is the detail-page error/empty collapse in a dialog.
  it('is failed, not nothing-matches, when the run could not be started', () => {
    expect(dryRunPhase({ starting: false, failed: true, agents: 0, returned: 0 })).toBe('failed')
  })

  it('is nothing-matches only when the controlplane dispatched to no agent', () => {
    expect(dryRunPhase({ starting: false, failed: false, agents: 0, returned: 0 })).toBe(
      'nothing-matches',
    )
  })

  it('is running until the first agent answers', () => {
    expect(dryRunPhase({ starting: false, failed: false, agents: 43, returned: 0 })).toBe('running')
  })

  // A partial fleet is results, not running: 3 of 43 is worth reading while the
  // rest arrive, and a dialog that waits for all 43 shows nothing at all if one
  // host is offline.
  it('is results as soon as one agent of the fleet has answered', () => {
    expect(dryRunPhase({ starting: false, failed: false, agents: 43, returned: 1 })).toBe('results')
    expect(dryRunPhase({ starting: false, failed: false, agents: 43, returned: 43 })).toBe(
      'results',
    )
  })

  // Starting outranks a previous failure, so a retry does not render the error
  // it is in the middle of clearing.
  it('shows the retry as starting rather than as the failure it is replacing', () => {
    expect(dryRunPhase({ starting: true, failed: true, agents: 0, returned: 0 })).toBe('starting')
  })
})
