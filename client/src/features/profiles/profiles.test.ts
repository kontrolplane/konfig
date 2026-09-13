import { describe, expect, it } from 'vitest'
import { declaredResources, includeIssues, mergeStack } from './profiles'
import type { Agent, Include, Module, Profile } from '@/lib/api/types'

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

const profile = (fields: Partial<Profile> & { name: string }): Profile => ({
  id: fields.name,
  selector: { requirements: [] },
  document: '',
  includes: [],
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

describe('declaredResources', () => {
  it('reads the block headers as the ids the converge report already uses', () => {
    const document = `file "motd" {
  path = "/etc/motd"
}

package "nginx" {
  ensure = "present"
}

service "nginx" {
  ensure = "running"
}`

    expect(declaredResources(document)).toEqual(['file.motd', 'package.nginx', 'service.nginx'])
  })

  // The indentation rule is the whole defence against a heredoc: a false clash
  // is worse than a missed one, because the page would name a conflict that
  // does not exist and send somebody to fix it.
  it('ignores a block header that is really file content', () => {
    const document = `file "unit" {
  content = <<EOT
    service "nginx" {
      ensure = "running"
    }
  EOT
}`

    expect(declaredResources(document)).toEqual(['file.unit'])
  })

  // A block type the controlplane grows and the console has not heard of yet is
  // skipped rather than guessed at.
  it('skips a block that is not a resource', () => {
    expect(declaredResources('parameter "zone" {\n}')).toEqual([])
    expect(declaredResources('')).toEqual([])
  })
})

// The layer stack is what answers "which profile won this resource, and why".
// The card used to draw the order and say none of it: not which end wins, not
// why two equal priorities are in the order they are, and never what was being
// won.
describe('mergeStack', () => {
  const fleet = [agent('web-01', { role: 'web' }), agent('db-01', { role: 'db' })]
  const base = profile({ name: 'base', priority: 0, document: 'file "motd" {\n}' })
  const web = profile({
    name: 'web',
    priority: 10,
    document: 'file "motd" {\n}\npackage "nginx" {\n}',
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'web' }] },
  })
  const db = profile({
    name: 'db',
    priority: 10,
    selector: { requirements: [{ fact: 'role', operator: 'equals', value: 'db' }] },
  })

  it('orders the layers the way the controlplane applies them and says which end wins', () => {
    const stack = mergeStack(base, [web, base, db], fleet)

    expect(stack.map((layer) => layer.profile.name)).toEqual(['base', 'db', 'web'])
    expect(stack[0].current).toBe(true)
    expect(stack.filter((layer) => layer.after).map((layer) => layer.profile.name)).toEqual([
      'db',
      'web',
    ])
  })

  // Only the profiles that share an agent with this one are in its stack, and a
  // layer covering some of them is marked by carrying fewer shared agents.
  it('keeps a layer that shares no agent out of the stack', () => {
    const stack = mergeStack(web, [web, db], fleet)

    expect(stack.map((layer) => layer.profile.name)).toEqual(['web'])
  })

  it('names the resources a layer and this profile both declare', () => {
    const stack = mergeStack(base, [base, web], fleet)
    const layer = stack.find((l) => l.profile.name === 'web')!

    expect(layer.clashes).toEqual(['file.motd'])
    expect(layer.after).toBe(true)
    expect(layer.shared.map((a) => a.name)).toEqual(['web-01'])
  })

  // Equal priorities are not arbitrary: the alphabetically later name is applied
  // last. The row says so, which is the sentence layering.ts asks for.
  it('marks a tie on priority, which the name then decides', () => {
    const other = profile({ name: 'zulu', priority: 10, document: 'file "motd" {\n}' })
    const stack = mergeStack(web, [web, other], fleet)
    const layer = stack.find((l) => l.profile.name === 'zulu')!

    expect(layer.tie).toBe(true)
    expect(layer.after).toBe(true)
  })
})
