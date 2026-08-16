import { describe, expect, it } from 'vitest'
import { buildStateSections, countStateResources } from './state'
import type { DesiredState } from '@/lib/api/types'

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

describe('beacons', () => {
  it('reads a beacon by what it watches, not by every field it could carry', () => {
    // A beacon's meaningful field differs per type: a file has a path, a service
    // a name, a disk a mount point and a threshold. Printing all of them would
    // put three empty columns next to every row.
    const sections = buildStateSections(
      state({
        beacons: [
          { name: 'traefik_up', type: 'service', service: 'traefik' },
          { name: 'root_disk', type: 'disk', mount_point: '/', threshold: 85, interval: 60 },
        ],
      }),
    )

    const beacons = sections.find((s) => s.label === 'beacons')
    expect(beacons?.rows).toHaveLength(2)

    const [service, disk] = beacons!.rows
    expect(service.detail).toBe('traefik')
    expect(service.badges).toContain('service')
    // The agent's default poll, shown rather than left blank: the interval is
    // what decides how fast a reactor can answer.
    expect(service.badges).toContain('every 10s')

    expect(disk.detail).toBe('/')
    expect(disk.badges).toContain('above 85%')
    expect(disk.badges).toContain('every 60s')
  })

  it('omits the section when a state arms nothing', () => {
    const sections = buildStateSections(state({ beacons: [] }))
    expect(sections.find((s) => s.label === 'beacons')?.rows ?? []).toHaveLength(0)
  })
})
