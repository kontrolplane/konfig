import { describe, expect, it } from 'vitest'
import {
  clashesFor,
  isMarker,
  looksSensitive,
  markerCounts,
  markerDisplay,
  overriddenKeys,
  valueKind,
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

// The marker forms are the declared way to keep a secret out of the console, and
// they were the only thing this page ever defended: `api_token = "s3cr3t"` is a
// plain literal, and a plain literal was printed in full beside a copy button.
// The name is the only evidence there is, so the match is deliberately generous
// - masking a port number costs one click, and printing a token costs it to
// every screen-share in the room.
describe('looksSensitive', () => {
  it('flags a literal whose key names a credential', () => {
    expect(looksSensitive('api_token', 's3cr3t')).toBe(true)
    expect(looksSensitive('db_password', 'hunter2')).toBe(true)
    expect(looksSensitive('TLS_KEY', '-----BEGIN')).toBe(true)
    expect(looksSensitive('aws_secret_access_key', 'abc')).toBe(true)
    expect(looksSensitive('registry_credential', 'abc')).toBe(true)
  })

  it('leaves an ordinary key alone', () => {
    expect(looksSensitive('log_level', 'debug')).toBe(false)
    expect(looksSensitive('port', '8080')).toBe(false)
  })

  // A marker is already unreadable and already labelled: masking it would hide
  // the one thing the row is there to say, which is that the controlplane
  // resolves this at dispatch.
  it('does not mask a marker, which is not the plaintext in the first place', () => {
    expect(looksSensitive('api_token', 'ENC[AES256_GCM,data:xx]')).toBe(false)
    expect(looksSensitive('api_token', 'env://APP_TOKEN')).toBe(false)
  })
})

describe('markerDisplay', () => {
  // The ciphertext carries nothing the "sealed" badge has not said, and wrapped
  // over four lines it is the most prominent thing in the card.
  it('shortens a sealed box and prints a reference as written', () => {
    expect(markerDisplay('ENC[AES256_GCM,data:xx,iv:yy,tag:zz,type:str]')).toBe('ENC[…]')
    expect(markerDisplay('env://APP_TOKEN')).toBe('env://APP_TOKEN')
    expect(markerDisplay('file:///run/secrets/token')).toBe('file:///run/secrets/token')
    expect(markerDisplay('debug')).toBe('debug')
  })
})

describe('markerCounts', () => {
  // A sealed box is a secret; an env:// or file:// reference is a dereference
  // into the controlplane's own environment. Counting both behind one Lock told
  // the reader more of the set was sealed than actually is.
  it('counts sealed boxes apart from references resolved at dispatch', () => {
    expect(
      markerCounts({
        token: 'ENC[abc]',
        other: 'ENC[def]',
        host: 'env://HOST',
        ca: 'file:///etc/ca.pem',
        level: 'debug',
      }),
    ).toEqual({ sealed: 2, resolved: 2 })
  })
})
