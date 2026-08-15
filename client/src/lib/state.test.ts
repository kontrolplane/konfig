import { describe, expect, it } from 'vitest'
import { buildStateSections, countStateResources } from './state'
import type { DesiredState } from './api/types'

// The API answers with every kind as an array; a dispatched task's payload is
// Go's marshalling of the same struct, where a kind with no resources is null.
// Both are read here, so the fixture only fills in what a case is about.
const state = (fields: Partial<DesiredState>) => ({ ...fields }) as DesiredState

describe('buildStateSections', () => {
  it('keys every row by the id the agent reports provenance and outcomes under', () => {
    const sections = buildStateSections(
      state({
        files: [{ name: 'motd', path: '/etc/motd', content: 'hello\n' }],
        commands: [{ name: 'deploy', run: '/opt/deploy.sh' }],
      }),
    )

    const ids = sections.flatMap((s) => s.rows.map((r) => r.id))
    // "cmd", not "command": the prefix is the agent's, and a section that
    // invented its own would pair one kind's rows with another's outcomes.
    expect(ids).toEqual(['file.motd', 'cmd.deploy'])
  })

  it('carries the fields each kind is read by', () => {
    const [files] = buildStateSections(
      state({
        files: [
          {
            name: 'motd',
            path: '/etc/motd',
            content: 'hello\n',
            owner: 'root',
            group: 'root',
            mode: '0644',
          },
        ],
      }),
    )

    expect(files?.rows[0]).toMatchObject({
      name: 'motd',
      detail: '/etc/motd',
      badges: ['root:root', '0644'],
      body: 'hello\n',
      language: 'conf',
    })
  })

  it('survives a kind that arrived as null', () => {
    // A state task's payload marshals an empty slice as null, and a payload pane
    // that threw on one would show nothing at all for the whole dispatch.
    const sections = buildStateSections(JSON.parse('{"files": null, "packages": null}'))
    expect(countStateResources(sections)).toBe(0)
  })

  it('counts resources across every kind', () => {
    const sections = buildStateSections(
      state({
        packages: [
          { name: 'nginx', ensure: 'present' },
          { name: 'curl', ensure: 'present' },
        ],
        sysctls: [{ name: 'vm.swappiness', value: '10' }],
      }),
    )
    expect(countStateResources(sections)).toBe(3)
  })
})
