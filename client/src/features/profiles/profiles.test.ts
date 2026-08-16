import { describe, expect, it } from 'vitest'
import { includeIssues } from './profiles'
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

  it('flags a parameter with no default that the include does not supply', () => {
    // Neither the parse nor the converge fails on this: renderInclude seeds
    // params with each parameter's default, so an unsupplied one renders as an
    // empty string on the host. Saying so here is the only warning there is.
    const issues = includeIssues(
      include({ tcp_ports: '22' }),
      module([{ name: 'tcp_ports' }, { name: 'zone' }]),
    )
    expect(issues).toEqual([{ kind: 'missing-arg', detail: 'zone is required and unset' }])
  })

  it('treats a declared empty default as optional, not as a missing argument', () => {
    // The distinction only exists because ModuleParameter.Default is a pointer
    // in Go: `default = ""` reaches the console as "", an absent default as
    // undefined. Collapsed, every optional-and-empty parameter reads as a typo.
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
