import { describe, expect, it } from 'vitest'
import { buildStateSections, countStateResources, unknownStateKinds } from './state'
import type { DesiredState } from '@/lib/api/types'

// The API answers with every kind as an array; a dispatched task's payload is
// Go's marshalling of the same struct, where a kind with no resources is null.
// Both are read here, so the fixture only fills in what a case is about.
const state = (fields: Partial<DesiredState>) => ({ ...fields }) as DesiredState

describe('buildStateSections', () => {
  // "cmd", not "command": the prefix is the agent's, and a section that
  // invented its own would pair one kind's rows with another's outcomes.
  it('keys every row by the id the agent reports provenance and outcomes under', () => {
    const sections = buildStateSections(
      state({
        files: [{ name: 'motd', path: '/etc/motd', content: 'hello\n' }],
        commands: [{ name: 'deploy', run: '/opt/deploy.sh' }],
      }),
    )

    const ids = sections.flatMap((s) => s.rows.map((r) => r.id))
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

  // A state task's payload marshals an empty slice as null, and a payload pane
  // that threw on one would show nothing at all for the whole dispatch.
  it('survives a kind that arrived as null', () => {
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
  // A beacon's meaningful field differs per type: a file has a path, a service
  // a name, a disk a mount point and a threshold. Printing all of them would
  // put three empty columns next to every row.
  //
  // The agent's default poll, shown rather than left blank: the interval is
  // what decides how fast a reactor can answer.
  it('reads a beacon by what it watches, not by every field it could carry', () => {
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

// One resource of every kind konfig converges, named so its id prefix is
// checkable. This is the fixture the totality test below is about: a kind
// missing from buildStateSections produces no section, contributes nothing to
// the count, and vanishes from the state tab without a word - which on the page
// that says what a machine is held to is the worst answer available, because it
// is indistinguishable from a machine that genuinely holds less.
const EVERY_KIND = state({
  files: [{ name: 'motd', path: '/etc/motd', content: 'hello\n' }],
  packages: [{ name: 'nginx', ensure: 'present' }],
  services: [{ name: 'nginx', ensure: 'running' }],
  commands: [{ name: 'deploy', run: '/opt/deploy.sh' }],
  users: [{ name: 'deploy', ensure: 'present' }],
  groups: [{ name: 'deploy', ensure: 'present' }],
  crons: [{ name: 'rotate', ensure: 'present', command: '/usr/bin/rotate', schedule: '0 3 * * *' }],
  gits: [{ name: 'app', repository: 'https://example.invalid/app.git', path: '/srv/app' }],
  archives: [{ name: 'bundle', source: 'https://example.invalid/b.tgz', path: '/opt/b' }],
  sysctls: [{ name: 'vm.swappiness', value: '10' }],
  mounts: [{ name: '/data', device: '/dev/sdb1', ensure: 'mounted' }],
  kernel_modules: [{ name: 'br_netfilter', ensure: 'present' }],
  lines: [
    {
      name: 'sshd_root',
      path: '/etc/ssh/sshd_config',
      line: 'PermitRootLogin no',
      ensure: 'present',
    },
  ],
  blocks: [{ name: 'hosts', path: '/etc/hosts', block: '10.0.0.1 db\n', ensure: 'present' }],
  pkgrepos: [
    { name: 'docker', ensure: 'present', uri: 'https://download.docker.com/linux/debian' },
  ],
  systemd_units: [{ name: 'app.service', ensure: 'present', content: '[Unit]\n' }],
  beacons: [{ name: 'traefik_up', type: 'service', service: 'traefik' }],
})

describe('the mapping over resource kinds', () => {
  // The prefixes are the agent's, not the console's: provenance and outcomes
  // arrive keyed by them, so a section that invented its own would decorate
  // rows with another kind's source and verdict. Pinned as one list because the
  // failure mode is a *missing* entry, which no per-kind test can see.
  it('covers every kind konfig converges, under the id the agent reports', () => {
    const ids = buildStateSections(EVERY_KIND).flatMap((s) => s.rows.map((r) => r.id))

    expect(ids).toEqual([
      'file.motd',
      'package.nginx',
      'service.nginx',
      'cmd.deploy',
      'user.deploy',
      'group.deploy',
      'cron.rotate',
      'git.app',
      'archive.bundle',
      'sysctl.vm.swappiness',
      'mount./data',
      'kernel_module.br_netfilter',
      'line_in_file.sshd_root',
      'block_in_file.hosts',
      'pkgrepo.docker',
      'systemd_unit.app.service',
      'beacon.traefik_up',
    ])
    expect(countStateResources(buildStateSections(EVERY_KIND))).toBe(17)
  })

  // Every section renders a name, so a row that is all chips and no subject
  // would be a resource an operator cannot identify.
  it('gives every row a name', () => {
    for (const section of buildStateSections(EVERY_KIND)) {
      for (const row of section.rows) expect(row.name).not.toBe('')
    }
  })
})

// Guards and requisites, and the distinction the product is explicit about:
// pkg/types/resource.go reserves `skipped` for a resource blocked by a failed
// requisite, and a satisfied guard is an unchanged no-op. The console can only
// render the difference honestly if the row says which of the two is on it - a
// file that reports "managed" on a host it was never written to is otherwise
// inexplicable.
describe('guards and requisites', () => {
  // The regression: guards were chipped by the `commands` section alone, while
  // pkg/types embeds Requisites in all seventeen kinds. A file carrying
  // `only_if` showed no guard at all, so the one fact that explains its verdict
  // was the one fact missing from its row.
  it('are read off every kind, not only off a command', () => {
    const [files] = buildStateSections(
      state({
        files: [
          {
            name: 'vip_conf',
            path: '/etc/keepalived/vip.conf',
            content: 'x\n',
            only_if: 'ip addr | grep -q 10.0.0.9',
            require: ['package.keepalived'],
          },
        ],
      }),
    )

    expect(files?.rows[0]?.badges).toContain('only_if')
    expect(files?.rows[0]?.badges).toContain('requires package.keepalived')
  })

  it('still reads a command the way it always did', () => {
    const sections = buildStateSections(
      state({
        commands: [{ name: 'deploy', run: '/opt/deploy.sh', creates: '/opt/done', unless: 'true' }],
      }),
    )

    const badges = sections.find((s) => s.label === 'commands')?.rows[0]?.badges
    expect(badges).toEqual(['creates /opt/done', 'unless'])
  })

  it('names each ordering edge separately, so a skip can be traced to one', () => {
    const sections = buildStateSections(
      state({
        services: [
          {
            name: 'nginx',
            ensure: 'running',
            watch: ['file.nginx_conf'],
            on_changes: ['package.nginx'],
            on_fail: ['cmd.alert'],
          },
        ],
      }),
    )

    const badges = sections.find((s) => s.label === 'services')?.rows[0]?.badges
    expect(badges).toContain('watches file.nginx_conf')
    expect(badges).toContain('on_changes package.nginx')
    expect(badges).toContain('on_fail cmd.alert')
  })

  it('says nothing about guards a document did not declare', () => {
    const [files] = buildStateSections(
      state({ files: [{ name: 'motd', path: '/etc/motd', content: '' }] }),
    )
    expect(files?.rows[0]?.badges).toEqual([])
  })
})

// Agents upgrade independently of the console, so a state document can carry a
// resource kind this bundle has never heard of. The console's answer has to be
// "we cannot read this", stated: the alternatives are showing a smaller desired
// state than the machine is held to, or letting the page call the machine
// converged on the strength of resources it never saw.
describe('kinds this console cannot read', () => {
  it('names a kind a newer agent sent, with the count it can vouch for', () => {
    const kinds = unknownStateKinds(
      JSON.parse(`{
        "files": [{"name": "motd", "path": "/etc/motd", "content": ""}],
        "zfs_datasets": [{"name": "tank/data"}, {"name": "tank/logs"}]
      }`),
    )

    expect(kinds).toEqual([{ kind: 'zfs_datasets', count: 2 }])
  })

  // Whatever the tab does about an unreadable kind, it must not do it about
  // provenance: `sources`, `outcomes` and the commit fields are the envelope
  // this page decorates the sections with, and reporting them as unreadable
  // resource kinds would put a warning on every converged host in the fleet.
  it('never reports the envelope as a resource kind', () => {
    expect(
      unknownStateKinds(
        state({
          files: [{ name: 'motd', path: '/etc/motd', content: '' }],
          sources: { 'file.motd': { origin: 'profile', profile_name: 'base' } },
          outcomes: { 'file.motd': 'unchanged' },
          converged_at: '2026-08-20T08:00:00Z',
          converged_sha: 'abc1234',
          source_sha: 'abc1234',
          orphans: [{ id: 'file.issue', kind: 'file' }],
        }),
      ),
    ).toEqual([])
  })

  // A newer agent sends every kind it knows about, including the ones this host
  // declares nothing of. Warning about those would put a permanent caveat on
  // every host in the fleet and train operators to ignore the one that matters.
  it('says nothing about a kind that arrived empty or null', () => {
    expect(unknownStateKinds(JSON.parse('{"zfs_datasets": [], "zpools": null}'))).toEqual([])
  })

  // A kind is free to change shape as well as appear. The field is populated,
  // so it is reported; the count is left off rather than guessed, because a
  // number the console made up about a machine is worse than no number.
  it('reports a kind that is not an array without inventing a count', () => {
    expect(unknownStateKinds(JSON.parse('{"zfs": {"pool": "tank"}}'))).toEqual([{ kind: 'zfs' }])
  })

  it('says nothing about a state this console reads in full', () => {
    expect(unknownStateKinds(EVERY_KIND)).toEqual([])
  })
})
