import { describe, expect, it } from 'vitest'
import {
  clashIndex,
  clashesFor,
  compareKeys,
  dataAsJson,
  entriesOf,
  fullText,
  isMarker,
  overriddenKeys,
  valueKind,
  VALUE_RENDER_LIMIT,
} from './values'
import type { Agent, Value } from '@/lib/api/types'

const value = (fields: Partial<Value> & { name: string }): Value => ({
  id: fields.name,
  selector: { requirements: [] },
  data: {},
  priority: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...fields,
})

const agent = (name: string, facts: Record<string, string>): Agent => ({
  id: name,
  name,
  status: 'online',
  organisation_id: '00000000-0000-0000-0000-000000000000',
  last_seen: '2026-01-01T00:00:00Z',
  facts,
})

describe('valueKind', () => {
  // Mirrors isSecretMarker in cmd/controlplane/main.go: the console must not
  // render a sealed box as though it were the value.
  //
  // Not a marker unless it is closed: half a marker is data.
  it('names what the controlplane will resolve at dispatch', () => {
    expect(valueKind('ENC[abc]')).toBe('sealed')
    expect(valueKind('env://APP_TOKEN')).toBe('env')
    expect(valueKind('file:///run/secrets/token')).toBe('file')
    expect(valueKind('plain')).toBe('literal')
    expect(valueKind('ENC[abc')).toBe('literal')
    expect(isMarker('plain')).toBe(false)
    expect(isMarker('ENC[abc]')).toBe(true)
  })

  // An empty payload is still a sealed box server-side (pkg/secrets.IsSealed is
  // prefix + suffix, nothing more), so the console has to agree: reading ENC[]
  // as a literal would print it as the value.
  it('agrees with pkg/secrets on the awkward boxes', () => {
    expect(valueKind('ENC[]')).toBe('sealed')
    expect(valueKind('ENC[a]b]')).toBe('sealed')
    expect(valueKind(' ENC[abc]')).toBe('literal')
    expect(valueKind('see ENC[abc] for this')).toBe('literal')
  })

  // Not a string at all. `Value.data` says this cannot happen; the page that
  // believed it rendered a TypeError instead of a value set.
  it('names a value that is not text rather than throwing on it', () => {
    expect(valueKind(null)).toBe('unreadable')
    expect(valueKind(undefined)).toBe('unreadable')
    expect(valueKind(8080)).toBe('unreadable')
    expect(valueKind({ nested: true })).toBe('unreadable')
    // And it is not counted as something the controlplane will resolve, which
    // is what the detail page's "resolved at dispatch" line claims.
    expect(isMarker(null)).toBe(false)
    expect(isMarker(8080)).toBe(false)
  })
})

describe('clashesFor', () => {
  const fleet = [agent('web-01', { role: 'web' }), agent('db-01', { role: 'db' })]

  const web = value({
    name: 'web',
    data: { log_level: 'debug' },
    priority: 10,
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
  })
  const fleetWide = value({ name: 'fleet', data: { log_level: 'info' }, priority: 0 })
  const dbOnly = value({
    name: 'db',
    data: { log_level: 'warn' },
    priority: 99,
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'db' }] },
  })

  // Both other sets declare the key, and both beat the fleet-wide one, each on
  // its own host.
  //
  // Order is not incidental: the console names list[0] as the set that
  // overrides this one, so the strongest override has to sort first.
  it('reports which set wins on the agents both actually match', () => {
    const clashes = clashesFor(fleetWide, [fleetWide, web, dbOnly], fleet)
    const list = clashes.get('log_level')

    expect(list).toBeDefined()
    expect(list!.every((clash) => clash.wins)).toBe(true)
    expect(list!.flatMap((clash) => clash.agents.map((a) => a.name)).sort()).toEqual([
      'db-01',
      'web-01',
    ])

    expect(list![0].other.name).toBe('db')
  })

  // web and db share the key but never share a host: neither overrides the
  // other anywhere, which is the case the console words differently.
  it('does not call an overlap an override when no agent sees both', () => {
    const clashes = clashesFor(web, [web, dbOnly], fleet)
    const list = clashes.get('log_level')!

    expect(list).toHaveLength(1)
    expect(list[0].agents).toHaveLength(0)
  })

  it('marks a tie on priority, which name then decides', () => {
    const a = value({ name: 'aaa', data: { key: '1' }, priority: 5 })
    const b = value({ name: 'bbb', data: { key: '1' }, priority: 5 })

    const clashes = clashesFor(a, [a, b], fleet)
    expect(clashes.get('key')![0].tie).toBe(true)
  })
})

describe('overriddenKeys', () => {
  // `a` is overridden on web-01; `b` is only overridden on a host this set
  // never reaches, so it is not dead config.
  it('lists only the keys another set actually beats on a shared agent', () => {
    const fleet = [agent('web-01', { role: 'web' })]
    const base = value({ name: 'base', data: { a: '1', b: '2' }, priority: 0 })
    const higher = value({ name: 'higher', data: { a: '9' }, priority: 10 })
    const elsewhere = value({
      name: 'elsewhere',
      data: { b: '9' },
      priority: 10,
      selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'db' }] },
    })

    expect(overriddenKeys(base, [base, higher, elsewhere], fleet)).toEqual(['a'])
  })
})

// The prototype chain, which `key in other.data` walked. Every object has a
// `toString`, so a set declaring a key by that name was reported as clashing
// with every other set in the repo, and `overriddenKeys` then called perfectly
// live config dead. `__proto__` is the same bug with a sharper edge: json
// parsing makes it an own property, so it really does arrive as a key.
describe('a key named after something on Object.prototype', () => {
  it('does not clash with a set that never declares it', () => {
    const fleet = [agent('web-01', { role: 'web' })]
    // Through JSON.parse, which is how this data reaches the console and the
    // only way `__proto__` becomes an own property: as an object literal it
    // would set the prototype instead and never appear in Object.keys, so a
    // literal here would assert nothing.
    const awkward = JSON.parse('{"toString":"x","__proto__":"y"}') as Record<string, string>
    const mine = value({ name: 'mine', data: awkward, priority: 0 })
    const other = value({ name: 'other', data: { unrelated: 'z' }, priority: 99 })

    const clashes = clashesFor(mine, [mine, other], fleet)

    expect(clashes.get('toString')).toBeUndefined()
    expect(clashes.get('__proto__')).toBeUndefined()
    expect(overriddenKeys(mine, [mine, other], fleet)).toEqual([])
  })

  // And the other half: a set that genuinely declares the same awkward key is
  // still a clash, so the fix above is about the prototype and not about
  // ignoring the key.
  it('still clashes with a set that does declare it', () => {
    const fleet = [agent('web-01', { role: 'web' })]
    const mine = value({ name: 'mine', data: { toString: 'x' }, priority: 0 })
    const other = value({ name: 'other', data: { toString: 'y' }, priority: 99 })

    expect(overriddenKeys(mine, [mine, other], fleet)).toEqual(['toString'])
  })
})

// The index is only ever a speed-up, so the contract is that it changes no
// answer: same sets, same order, same agents, same wins and ties, for every set
// in a list - including the awkward keys above and a set no agent matches.
describe('clashIndex', () => {
  const fleet = [
    agent('web-01', { role: 'web', env: 'prod' }),
    agent('web-02', { role: 'web', env: 'staging' }),
    agent('db-01', { role: 'db', env: 'prod' }),
  ]
  const role = (r: string) => ({
    requirements: [{ fact: 'role', operator: 'equals' as const, value: r }],
  })
  const all = [
    value({ name: 'base', data: { a: '1', b: '2', c: '3' }, priority: 0 }),
    value({ name: 'web', data: { a: '9', b: '8' }, priority: 10, selector: role('web') }),
    value({ name: 'db', data: { a: '7', c: '6' }, priority: 10, selector: role('db') }),
    value({ name: 'tie', data: { b: '5' }, priority: 10, selector: role('web') }),
    value({ name: 'nobody', data: { a: '0' }, priority: 50, selector: role('cache') }),
    value({
      name: 'awkward',
      data: JSON.parse('{"toString":"x","__proto__":"y","a":"z"}') as Record<string, string>,
      priority: 5,
    }),
  ]

  it('answers exactly what the unindexed walk answers', () => {
    const index = clashIndex(all, fleet)
    for (const v of all) {
      expect(clashesFor(v, all, fleet, index)).toEqual(clashesFor(v, all, fleet))
      expect(overriddenKeys(v, all, fleet, index)).toEqual(overriddenKeys(v, all, fleet))
      expect(index.matched(v)).toEqual(fleet.filter((a) => index.matches(v, a)))
    }
  })

  // Built from other arrays, an index would answer from data the caller no
  // longer holds; it is ignored instead, so the result follows the arguments.
  it('is ignored when it was built from a different fleet or list', () => {
    const stale = clashIndex(all, [])
    const fresh = clashesFor(all[0], all, fleet)

    expect(clashesFor(all[0], all, fleet, stale)).toEqual(fresh)
    expect(clashesFor(all[0], all, fleet, clashIndex(all.slice(0, 2), fleet))).toEqual(fresh)
  })
})

describe('compareKeys', () => {
  // A shared collator in place of localeCompare per comparison, which is the
  // same collation by definition; this pins that it stays the same order.
  it('orders keys exactly as localeCompare does', () => {
    const keys = ['b', 'A', 'a', 'B', '_x', 'Z9', 'z10', 'é', 'e', 'LOG_LEVEL', 'log_level']
    expect([...keys].sort(compareKeys)).toEqual([...keys].sort((a, b) => a.localeCompare(b)))
  })
})

describe('entriesOf', () => {
  // The assertion this feature exists for. A sealed value's ciphertext must not
  // come out of here at all: the view has no branch that could print it because
  // it is never handed the string. See views.test.tsx for the same promise
  // asserted against the rendered markup.
  it('never returns a sealed value, or anything derived from one', () => {
    const sealed = value({
      name: 'secrets',
      data: { api_key: 'ENC[c2VjcmV0LXBsYWludGV4dA==]', log_level: 'debug' },
    })

    const entries = entriesOf(sealed)
    const key = entries.find((entry) => entry.key === 'api_key')!

    expect(key.kind).toBe('sealed')
    expect(key.text).toBe('')
    // Not the ciphertext's length either: a NaCl box is the plaintext plus a
    // constant, so a character count is the secret's length in public.
    expect(key.length).toBe(0)
    expect(JSON.stringify(entries)).not.toContain('ENC[')
    expect(JSON.stringify(entries)).not.toContain('c2VjcmV0')

    // The unsealed key beside it is untouched, so the redaction is about the
    // marker and not about the whole set.
    expect(entries.find((entry) => entry.key === 'log_level')!.text).toBe('debug')
  })

  // Every json shape `data` can arrive as. None of these can be produced by a
  // Go map[string]string, which is exactly why they are here: the console's own
  // type says they cannot happen, and a page that believes its types renders a
  // TypeError as a blank value set.
  it('reads every shape the wire can hold without throwing', () => {
    const odd = value({
      name: 'odd',
      data: {
        nothing: null,
        number: 8080,
        boolean: true,
        list: [],
        object: {},
        nested: { a: { b: ['c'] } },
        'a key with spaces/and:punctuation!': 'fine',
        empty: '',
      } as unknown as Record<string, string>,
    })

    const entries = entriesOf(odd)
    const byKey = new Map(entries.map((entry) => [entry.key, entry]))

    expect(entries).toHaveLength(8)
    // Honest rather than blank: each one says what it is, and none of them is
    // silently dropped or rendered as "[object Object]".
    expect(byKey.get('nothing')).toMatchObject({ kind: 'unreadable', text: 'null' })
    expect(byKey.get('number')).toMatchObject({ kind: 'unreadable', text: '8080' })
    expect(byKey.get('boolean')).toMatchObject({ kind: 'unreadable', text: 'true' })
    expect(byKey.get('list')).toMatchObject({ kind: 'unreadable', text: '[]' })
    expect(byKey.get('object')).toMatchObject({ kind: 'unreadable', text: '{}' })
    expect(byKey.get('nested')!.text).toBe('{"a":{"b":["c"]}}')
    expect(byKey.get('a key with spaces/and:punctuation!')!.kind).toBe('literal')
    // An empty string is a literal the operator wrote, not a missing value: the
    // page has a different sentence for each.
    expect(byKey.get('empty')).toMatchObject({ kind: 'literal', text: '', length: 0 })
  })

  // A cycle cannot come off the wire (this data came out of JSON.parse), but
  // JSON.stringify throws a TypeError on one, and a TypeError raised while
  // rendering is a white page for the whole route rather than one bad cell.
  it('survives a cyclic value', () => {
    const cyclic: Record<string, unknown> = { self: null }
    cyclic.self = cyclic

    const odd = value({
      name: 'cyclic',
      data: { loop: cyclic } as unknown as Record<string, string>,
    })

    expect(() => entriesOf(odd)).not.toThrow()
    expect(entriesOf(odd)[0]).toMatchObject({ kind: 'unreadable' })
    expect(entriesOf(odd)[0].text.length).toBeLessThan(100)
  })

  it('handles a value set whose data is null on the wire', () => {
    expect(
      entriesOf(value({ name: 'nil', data: null as unknown as Record<string, string> })),
    ).toEqual([])
  })

  // The DOM cap. The full value stays available to the clipboard; what is
  // capped is what the browser has to lay out.
  it('cuts a value too long to paste into the page, and says so', () => {
    const long = 'x'.repeat(VALUE_RENDER_LIMIT + 500)
    const entry = entriesOf(value({ name: 'big', data: { blob: long } }))[0]

    expect(entry.text).toHaveLength(VALUE_RENDER_LIMIT)
    expect(entry.truncated).toBe(true)
    expect(entry.length).toBe(VALUE_RENDER_LIMIT + 500)
  })

  it('marks a value whose formatting is part of it', () => {
    const entry = entriesOf(value({ name: 'doc', data: { config: 'a: 1\nb: 2\n' } }))[0]

    expect(entry.multiline).toBe(true)
    expect(entry.truncated).toBe(false)
  })

  it('sorts by key so the page order does not follow the json', () => {
    const entries = entriesOf(value({ name: 'sorted', data: { b: '1', a: '2', C: '3' } }))

    expect(entries.map((entry) => entry.key)).toEqual(['a', 'b', 'C'])
  })
})

describe('dataAsJson', () => {
  // The clipboard is the one way off this page that is not the DOM, and the one
  // that ends up pasted into a pull request. The whole point of a sealed value
  // is that this paste is safe.
  it('redacts every sealed value and counts what it redacted', () => {
    const set = value({
      name: 'secrets',
      data: { api_key: 'ENC[c2VjcmV0]', token: 'ENC[bW9yZQ==]', log_level: 'debug' },
    })

    const { json, sealed } = dataAsJson(set)

    expect(sealed).toBe(2)
    expect(json).not.toContain('ENC[')
    expect(json).not.toContain('c2VjcmV0')
    expect(json).toContain('<sealed>')
    // The keys and the unsealed values are all still there: a redacted set is
    // still the thing worth pasting.
    expect(json).toContain('api_key')
    expect(json).toContain('debug')
  })

  // An env:// or file:// marker is a reference by name, not contents - the
  // controlplane's own audit trail keeps the key and drops the marker for
  // sealed boxes only - so these are copied as they are shown.
  it('keeps env and file references, which name a resource rather than hold one', () => {
    const { json, sealed } = dataAsJson(
      value({ name: 'refs', data: { token: 'env://APP_TOKEN', cert: 'file:///run/cert' } }),
    )

    expect(sealed).toBe(0)
    expect(json).toContain('env://APP_TOKEN')
  })

  it('reports rather than inventing json it could not build', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    const { json } = dataAsJson(
      value({ name: 'cyclic', data: { loop: cyclic } as unknown as Record<string, string> }),
    )

    expect(json).toBeNull()
  })
})

describe('fullText', () => {
  // What the per-key copy button hands over. It is the one function here that
  // lifts the render cap, which is exactly why it is also the one that has to
  // refuse a sealed key.
  it('gives the whole value, and nothing at all for a sealed one', () => {
    const long = 'y'.repeat(VALUE_RENDER_LIMIT + 10)
    const set = value({
      name: 'mixed',
      data: { blob: long, api_key: 'ENC[c2VjcmV0]', empty: '' },
    })

    // Uncapped, unlike what the page renders: a button labelled "blob copied"
    // that copied the first four thousand characters is worse than no button.
    expect(fullText(set, 'blob')).toHaveLength(VALUE_RENDER_LIMIT + 10)
    expect(fullText(set, 'api_key')).toBeNull()
    // An empty literal is still a value the operator wrote, so it is copyable;
    // only a key the set does not declare is null alongside the sealed one.
    expect(fullText(set, 'empty')).toBe('')
    expect(fullText(set, 'nonexistent')).toBeNull()
    // And not through the prototype, for the same reason clashesFor no longer
    // uses `in`.
    expect(fullText(set, 'toString')).toBeNull()
  })
})
