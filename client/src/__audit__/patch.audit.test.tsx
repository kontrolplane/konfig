import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { Agent, Vulnerability, VulnerabilityReport } from '@/lib/api/types'
import { agentKeys, agentsQuery } from '@/features/agents/queries'
import { patchKeys, vulnerabilitiesQuery } from '@/features/patch/queries'
import { View as Patch, GroupHeading } from '@/features/patch/views/View'
import { PatchBadge } from '@/features/patch/components/PatchBadge'
import type { PatchRow } from '@/features/patch/posture'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

// Writes the patch posture page to .html for a WebKit render. Not an assertion
// test: the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const KEY = patchKeys.vulnerabilities(undefined)

// Every `to` this page and its advisory panel link at, plus the ones FleetFlow's
// patch chain and its documentation corner add. An unresolved one throws into
// the router boundary and renders '', which looks like a page with no bugs.
const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/jobs',
  '/automation',
  '/documentation',
] as const

// The fleet. Long hostnames because that is the column the table has to give
// width to, and long fact values because one of them ends up in an `h3` as a
// group heading.
const host = (name: string, facts: Record<string, string>, over: Partial<Agent> = {}): Agent =>
  ({
    id: name,
    name,
    status: 'online',
    last_seen: '2026-09-14T07:52:10Z',
    facts,
    ...over,
  }) as Agent

// A fact value nobody bounded: the datacentre fact is operator-written, and it
// is what `group by` puts in a heading.
const DC_LONG = 'eu-central-1-frankfurt-availability-zone-b-rack-b12-cage-4'
const DC_SHORT = 'eu-west-2-london-availability-zone-a'

const OS_LONG = 'Debian GNU/Linux 12 (bookworm), backports enabled, unattended-upgrades off'

const fleet: Agent[] = [
  host('kubernetes-worker-node-014.rack-b12.dc-fra1.prod.kontrolplane.internal', {
    pending_updates: '148',
    security_updates: '37',
    reboot_required: 'true',
    datacentre: DC_LONG,
    operating_system: OS_LONG,
  }),
  host(LONG.hostname, {
    pending_updates: '12',
    security_updates: '3',
    reboot_required: 'false',
    datacentre: DC_LONG,
    operating_system: OS_LONG,
  }),
  host('postgres-primary-01.eu-central-1.prod.internal', {
    pending_updates: '4',
    security_updates: '0',
    reboot_required: 'true',
    datacentre: DC_LONG,
    operating_system: 'Rocky Linux 9.4 (Blue Onyx)',
  }),
  host('bastion.eu-west-2.prod.internal', {
    pending_updates: '2',
    security_updates: '0',
    reboot_required: 'false',
    datacentre: DC_SHORT,
    operating_system: 'Rocky Linux 9.4 (Blue Onyx)',
  }),
  host('build-runner-09.eu-west-2.ci.internal', {
    pending_updates: '0',
    security_updates: '0',
    reboot_required: 'false',
    datacentre: DC_SHORT,
    operating_system: OS_LONG,
  }),
  // Reports nothing at all: the em-dash cells and the "not reported" badge.
  host(
    'legacy-mail-relay.dc-ams1.corp.internal',
    { datacentre: DC_SHORT },
    {
      status: 'unreachable',
    },
  ),
  host(
    'alpine-edge-cache-22.dc-ams1.corp.internal',
    { datacentre: DC_SHORT },
    {
      status: 'offline',
    },
  ),
]

// Twelve hosts on one advisory, each a real-length hostname: the affected-hosts
// cell is a flex row of links and this is what fills it.
const TWELVE = Array.from(
  { length: 12 },
  (_, i) =>
    `kubernetes-worker-node-${String(i + 1).padStart(3, '0')}.rack-b12.dc-fra1.prod.kontrolplane.internal`,
)

// 200 characters of prose in a table cell, which is what a CVE summary is.
const SUMMARY_200 =
  'A flaw was found in the way the library parses nested multipart boundaries, allowing a remote attacker to exhaust available memory by sending a crafted request with deeply nested parts to the server.'

const advisory = (over: Partial<Vulnerability>): Vulnerability =>
  ({
    id: LONG.cve,
    aliases: [LONG.cve],
    ecosystem: 'Debian:12',
    package: 'libssl3',
    version: '3.0.11-1~deb12u2',
    agents: ['web-edge-07.eu-central-1.prod.internal'],
    ...over,
  }) as Vulnerability

const advisories: Vulnerability[] = [
  // A 200-character summary, on the advisory with the widest host list.
  advisory({
    id: 'GHSA-3xvq-p6c4-mfvq',
    aliases: ['CVE-2026-21984', 'GHSA-3xvq-p6c4-mfvq'],
    summary: SUMMARY_200,
    severity: 'CRITICAL',
    package: 'python3-multipart-formdata-parser',
    version: '>=1.2.3 <1.4.0',
    agents: TWELVE,
  }),
  // A CVSS string rather than a word: `pickSeverity` emits "<type> <score>"
  // when the database has no word of its own, so the badge relabels it to
  // critical and keeps the original as the hint.
  advisory({
    id: 'DSA-5610-1',
    aliases: ['CVE-2026-4711'],
    severity: 'CVSS_V3 9.8',
    summary:
      'Multiple vulnerabilities were discovered in the OpenSSL library, the worst of which may result in denial of service.',
    package: 'openssl',
    version: '>=3.0.0 <3.0.13-1~deb12u1',
    agents: [
      'kubernetes-worker-node-014.rack-b12.dc-fra1.prod.kontrolplane.internal',
      'postgres-primary-01.eu-central-1.prod.internal',
    ],
  }),
  // A severity word nobody mapped, which renders `data-verbatim` in a badge.
  // Debian's tracker really does say "unimportant", and a vendor really does
  // append its reasoning to it.
  advisory({
    id: 'DSA-5622-1',
    aliases: ['CVE-2026-30188'],
    severity: 'unimportant (end-of-life, no DSA will be issued for bookworm)',
    summary: 'Integer overflow in the PNG decoder when handling oversized iTXt chunks.',
    package: 'libpng16-16',
    version: '1.6.39-2',
    agents: ['bastion.eu-west-2.prod.internal', 'build-runner-09.eu-west-2.ci.internal'],
  }),
  // No severity stated at all: the em dash through HintTooltip.
  advisory({
    id: 'RHSA-2026:1188',
    aliases: ['CVE-2026-9932'],
    summary: undefined,
    severity: '',
    package: 'kernel-core',
    version: '5.14.0-427.13.1.el9_4',
    agents: ['postgres-primary-01.eu-central-1.prod.internal'],
  }),
  // An opaque id with no CVE alias and a long version range.
  advisory({
    id: 'OSV-2026-0417',
    aliases: [],
    severity: 'MODERATE',
    summary:
      'Out-of-bounds read in the ASN.1 template parser reachable from certificate verification.',
    package: 'libtasn1-6',
    version: '>=4.19.0-2 <4.19.0-3+deb12u1',
    agents: [LONG.hostname],
  }),
  advisory({
    id: 'USN-6892-1',
    aliases: ['CVE-2026-1015'],
    severity: 'LOW',
    summary: 'A denial of service in the zlib inflate routine.',
    package: 'zlib1g',
    version: '1:1.2.13.dfsg-1',
    agents: ['alpine-edge-cache-22.dc-ams1.corp.internal'],
  }),
]

const report = (over: Partial<VulnerabilityReport>): VulnerabilityReport =>
  ({
    enabled: true,
    source: 'https://api.osv.dev',
    inventoried_hosts: 5,
    total_hosts: fleet.length,
    oldest_collected: '2026-09-11T04:00:00Z',
    vulnerabilities: [],
    ...over,
  }) as VulnerabilityReport

// The loaded page: advisories *and* a lookup that partially failed, which is a
// report carrying both rows and an error.
const LOADED = report({
  vulnerabilities: advisories,
  error:
    'osv.dev returned 502 for 3 of 7 ecosystem batches (Alpine:v3.19, Rocky:9, Debian:11); the packages in those batches were not answered for',
})

const loaded: Omit<PageCase, 'name' | 'width'> = {
  path: '/patch',
  component: Patch,
  destinations: DESTINATIONS,
  seed: (client) => {
    client.setQueryData(KEY, LOADED)
    client.setQueryData(agentKeys.all, fleet)
  },
}

// The four readings that swap the page body.

// Not scanned: the feature is on, no host has reported an inventory.
const notScanned: Omit<PageCase, 'name' | 'width'> = {
  ...loaded,
  seed: (client) => {
    client.setQueryData(KEY, report({ inventoried_hosts: 0, oldest_collected: undefined }))
    client.setQueryData(agentKeys.all, fleet)
  },
}

// Clean: every host inventoried, nothing known against them.
const clean: Omit<PageCase, 'name' | 'width'> = {
  ...loaded,
  seed: (client) => {
    client.setQueryData(KEY, report({ inventoried_hosts: fleet.length }))
    client.setQueryData(agentKeys.all, fleet)
  },
}

// Disabled: the deployment never turned the feature on, so the page is a 404.
const disabled: Omit<PageCase, 'name' | 'width'> = {
  ...loaded,
  seed: (client) => {
    client.setQueryData(KEY, report({ enabled: false, source: undefined }))
    client.setQueryData(agentKeys.all, fleet)
  },
}

// A private OSV mirror: the source is a long internal URL, which both lands in
// the footnote as a `code` and turns every advisory id back into plain text
// (advisoryHref only links osv.dev), so this is the unlinked id path.
const mirror: Omit<PageCase, 'name' | 'width'> = {
  ...loaded,
  seed: (client) => {
    client.setQueryData(
      KEY,
      report({
        vulnerabilities: advisories.slice(0, 3),
        source:
          'https://advisories.platform.internal.kontrolplane.example/osv/v1/mirror-eu-central-1/query',
      }),
    )
    client.setQueryData(agentKeys.all, fleet)
  },
}

// Failed fetch: both reads reject for real, so the cache is exactly what an
// unreachable controlplane leaves. The page still renders (patch.failed), with
// em dashes in the band and its own wording where the table was.
const failed: Omit<PageCase, 'name' | 'width'> = {
  ...loaded,
  seed: async (client) => {
    const boom = () => Promise.reject(new Error('the controlplane is unreachable'))
    await client.prefetchQuery({ ...vulnerabilitiesQuery(), queryFn: boom })
    await client.prefetchQuery({ ...agentsQuery(), queryFn: boom })
  },
}

// The group heading, which the page only renders once a fact is picked from the
// `group by` select - and picking one needs JS, which this harness does not run.
// Rendered directly instead, at the same widths, because the heading is an
// unbounded fact *value* in an `h3` and that is exactly what wants looking at.
const groupRow = (name: string, security: number | null): PatchRow => ({
  id: name,
  name,
  status: 'online',
  lastSeen: '2026-09-14T07:52:10Z',
  pending: security === null ? null : security + 4,
  security,
  rebootRequired: false,
  facts: {},
})

function Headings() {
  return (
    <div className="flex flex-col gap-6">
      <GroupHeading
        group={{
          key: DC_LONG,
          rows: [groupRow('a', 37), groupRow('b', 3)],
          totals: {
            hosts: 2,
            security: 2,
            pending: 2,
            reboot: 1,
            unknown: 0,
            pendingPackages: 160,
            securityPackages: 40,
          },
        }}
      />
      <GroupHeading
        group={{
          key: OS_LONG,
          rows: [groupRow('c', 0)],
          totals: {
            hosts: 1,
            security: 0,
            pending: 1,
            reboot: 0,
            unknown: 0,
            pendingPackages: 4,
            securityPackages: 0,
          },
        }}
      />
      <GroupHeading
        group={{
          key: '(not reported)',
          rows: [groupRow('d', null)],
          totals: {
            hosts: 1,
            security: 0,
            pending: 0,
            reboot: 0,
            unknown: 1,
            pendingPackages: 0,
            securityPackages: 0,
          },
        }}
      />
    </div>
  )
}

// The five patch badges, which this page renders in a table cell and three agent
// surfaces render beside a hostname. Side by side and in a narrow column, since
// the longest label ("security updates") is two words in a nowrap pill.
function Badges() {
  const rows: PatchRow[] = [
    groupRow('security', 37),
    { ...groupRow('reboot', 0), rebootRequired: true },
    groupRow('pending', 0),
    { ...groupRow('clean', 0), pending: 0 },
    { ...groupRow('unknown', null), pending: null, rebootRequired: null },
  ]
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {rows.map((row) => (
          <PatchBadge key={row.name} row={row} />
        ))}
      </div>
      <div className="flex w-32 flex-col items-start gap-2 border border-dashed p-2">
        {rows.map((row) => (
          <PatchBadge key={row.name} row={row} />
        ))}
      </div>
    </div>
  )
}

// The `group by` trigger, which the page renders blank in this harness: Radix
// resolves a SelectValue's label from item registration, which needs a client
// mount. Passed the label directly instead, because the value is a fact *key*
// off the operator's konfig.hcl and the trigger is a fixed w-44.
function Toolbar() {
  const key = 'security_baseline_profile_version'
  return (
    <div className="flex items-center gap-2">
      <span className="text-ui text-muted-foreground">group by</span>
      <Select value={key}>
        <SelectTrigger className="h-8 w-44" aria-label="group hosts by a fact">
          <SelectValue data-verbatim>{key}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={key}>{key}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

// The host table sits below the flow, the stat band and the whole advisory
// panel, which together are taller than the harness's render window - so a
// full-page render simply crops above it. This scrolls the page instead: the
// component is the real `View`, shifted up so the `hosts` section lands in the
// window. Content above y=0 is not painted, which is exactly what a scrolled
// browser shows.
const scrolled = (by: number) =>
  function ScrolledToHosts() {
    return (
      <div style={{ marginTop: -by }}>
        <Patch />
      </div>
    )
  }

describe('patch posture layout', () => {
  it.each([
    ['patch-desktop', undefined, loaded],
    ['patch-narrow', 560, loaded],
    ['patch-mirror-desktop', undefined, mirror],
    ['patch-mirror-narrow', 560, mirror],
    ['patch-not-scanned-desktop', undefined, notScanned],
    ['patch-not-scanned-narrow', 560, notScanned],
    ['patch-clean-desktop', undefined, clean],
    ['patch-clean-narrow', 560, clean],
    ['patch-disabled-desktop', undefined, disabled],
    ['patch-disabled-narrow', 560, disabled],
    ['patch-failed-desktop', undefined, failed],
    ['patch-failed-narrow', 560, failed],
  ])('writes %s', async (name, width, page) => {
    await writePage(
      {
        ...(page as Omit<PageCase, 'name' | 'width'>),
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })

  it.each([
    ['patch-hosts-desktop', undefined, { ...clean, component: scrolled(880) }],
    ['patch-hosts-narrow', 560, { ...clean, component: scrolled(1250) }],
  ])('writes %s', async (name, width, page) => {
    await writePage(
      {
        ...(page as Omit<PageCase, 'name' | 'width'>),
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })

  it.each([
    ['patch-groups-desktop', undefined],
    ['patch-groups-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        path: '/patch',
        component: Headings,
        name: name as string,
        width: width as number | undefined,
      },
      OUT,
    )
  })

  it('writes patch-badges', async () => {
    await writePage({ path: '/patch', component: Badges, name: 'patch-badges' }, OUT)
  })

  it('writes patch-toolbar', async () => {
    await writePage({ path: '/patch', component: Toolbar, name: 'patch-toolbar' }, OUT)
  })
})
