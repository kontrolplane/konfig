import { describe, it } from 'vitest'
import { writePage, type PageCase } from './harness'
import type { DesiredState, Selector } from '@/lib/api/types'
import { fileKeys } from '@/features/files/queries'
import { PayloadView } from '@/components/PayloadView'
import { SelectorCard } from '@/components/SelectorCard'
import { DeclaredIn } from '@/components/DeclaredIn'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DetailCard,
  DetailColumns,
  DetailPage,
  DetailRow,
  DetailSection,
} from '@/components/Detail'

// Second pass: wrapping QUALITY of the shared primitives, against TYPICAL fleet
// content. Every other file in here seeds adversarial values on purpose, which
// answers "is anything cut off" and cannot answer "does anything wrap that
// should not". So this one seeds the hostnames, paths and selectors an operator
// actually has, with one long value beside each for contrast.
//
// The geometry is the real one: DetailColumns is what every detail page puts
// these primitives in, so the wide column is 2fr and the aside is 1fr. A
// primitive judged in a full-width box is judged at a width it never gets.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const fact = (f: string, value: string) => ({ fact: f, operator: 'equals' as const, value })

const TYPICAL: Selector = { requirements: [fact('role', 'web'), fact('environment', 'production')] }

// One long one for contrast: a fully-qualified fact name whose value is a path.
const LONGISH: Selector = {
  requirements: [
    fact('kubernetes.io/cluster-service-account-name', 'konfig-agent-eu-central-1'),
    fact('datacentre', 'eu-central-1'),
  ],
}

// A function's arguments, as `konfig run` really sends them: a short command, a
// host, a status, an exit code, and a comma-separated selector.
const typicalArgs: Record<string, unknown> = {
  host: 'web-01',
  status: 'completed',
  command: 'systemctl restart traefik',
  exit_code: 0,
  selector: 'role=web,environment=production',
}

// The same payload with one pathological value in it, so the fallback can be
// seen beside the typical rows rather than on its own page.
const mixedArgs: Record<string, unknown> = {
  ...typicalArgs,
  // The 60-character selector the jobs audit saw sliced as
  // `environment=productio`/`n,datacentre=`.
  selector: 'role=edge,environment=production,datacentre=eu-central-1',
  // A key long enough to test the `shrink-0` dt, which never wraps and so can
  // only push the value off the row.
  MIDDLEWARE_CHAIN_DEFINITION_DOCUMENT_PATH: '/etc/traefik/dynamic/middlewares.yml',
  digest: 'sha256:9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f99f2c4a7e1b83d5604fa219c8',
}

// A typical state dispatch: three files, two packages, two services. Short
// names, ordinary paths, nothing adversarial.
const typicalState: DesiredState = {
  files: [
    {
      name: 'traefik',
      path: '/etc/traefik/traefik.yml',
      owner: 'root',
      group: 'root',
      mode: '0644',
    },
    { name: 'motd', path: '/etc/motd', content: 'managed by konfig\n' },
    {
      name: 'node-exporter-textfile',
      path: '/var/lib/node_exporter/textfile_collector/konfig.prom',
    },
  ],
  packages: [
    { name: 'traefik', ensure: 'present', version: '3.7.13' },
    { name: 'node_exporter', ensure: 'present' },
  ],
  services: [
    { name: 'traefik', ensure: 'running', enabled: true },
    { name: 'node_exporter', ensure: 'running' },
  ],
  commands: [{ name: 'reload-traefik', run: 'systemctl reload traefik' }],
} as unknown as DesiredState

function Primitives() {
  return (
    <DetailPage
      backTo="/profiles"
      backLabel="profiles"
      title="web-tier"
      subject="profile"
      meta={['priority 10', 'updated 2 hours ago']}
    >
      <DetailColumns
        aside={
          <>
            <DetailSection label="targets (typical)">
              <SelectorCard selector={TYPICAL} subject="this profile" />
            </DetailSection>
            <DetailSection label="targets (long)">
              <SelectorCard selector={LONGISH} subject="this profile" />
            </DetailSection>
            <DetailSection label="facts">
              <DetailCard>
                <DetailRow label="hostname">web-01</DetailRow>
                <DetailRow label="operating system">ubuntu 24.04</DetailRow>
                <DetailRow label="agent version">1.24.0</DetailRow>
                <DetailRow label="datacentre">eu-west-1</DetailRow>
                <DetailRow label="kubernetes.io/cluster-service-account-name">
                  konfig-agent-eu-central-1
                </DetailRow>
              </DetailCard>
              <DeclaredIn path="profiles/web.hcl" />
              <DeclaredIn path="environments/production/eu-central-1/profiles/web-tier-prod.hcl" />
            </DetailSection>
            <DetailSection label="payload (aside width)">
              <PayloadView payload={typicalArgs} />
            </DetailSection>
          </>
        }
      >
        <DetailSection label="arguments (typical)">
          <PayloadView payload={typicalArgs} />
        </DetailSection>
        <DetailSection label="arguments (one long value)">
          <PayloadView payload={mixedArgs} />
        </DetailSection>
        <DetailSection label="state payload (typical)">
          <PayloadView payload={{ state: typicalState, test: false, fast: false }} />
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}

// The h1: a typical entity name, and the long one three agents reported as
// clipped with no recourse. Rendered with the badges and actions a real detail
// page puts on that row, because the h1 only competes for width when they are
// there - the title row is `flex flex-wrap`, so an h1 alone simply gets the
// whole line.
function Titles() {
  const badges = (
    <>
      <Badge>online</Badge>
      <Badge variant="secondary">priority 15</Badge>
    </>
  )
  const actions = (
    <>
      <Button size="sm" variant="outline">
        converge now
      </Button>
      <Button size="sm" variant="outline">
        dry run
      </Button>
    </>
  )

  return (
    <div className="space-y-8">
      <DetailPage
        backTo="/agents"
        backLabel="agents"
        title="web-01"
        subject="agent"
        badges={badges}
        actions={actions}
        meta={['online']}
      >
        <p className="text-sm text-muted-foreground">typical</p>
      </DetailPage>
      <DetailPage
        backTo="/agents"
        backLabel="agents"
        title="web-edge-07.eu-central-1.prod.internal"
        subject="agent"
        badges={badges}
        actions={actions}
        meta={['online']}
      >
        <p className="text-sm text-muted-foreground">long hostname</p>
      </DetailPage>
      <DetailPage
        backTo="/profiles"
        backLabel="profiles"
        title="environments/production/eu-central-1/regional-overrides-and-ratelimit-freeze-for-the-edge-fleet-during-incident-2026-09-13"
        subject="profile"
        badges={badges}
        actions={actions}
        meta={['priority 15']}
      >
        <p className="text-sm text-muted-foreground">long profile name</p>
      </DetailPage>
    </div>
  )
}

// The three candidate treatments on the same strings at the same width, because
// the choice between them is a claim about what WebKit does with a real break
// opportunity and that claim has to be looked at rather than reasoned about.
const STRINGS = [
  'role=web,environment=production',
  'environments/production/eu-central-1/profiles/web-tier-prod.hcl',
  'kubernetes.io/cluster-service-account-name',
  '/var/lib/node_exporter/textfile_collector/konfig.prom',
  'web-edge-07.eu-central-1.prod.internal',
  'sha256:9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
]

const TREATMENTS = ['break-all', 'break-words', 'wrap-anywhere'] as const

function Breaks() {
  return (
    <div className="space-y-6">
      {[180, 260].map((w) => (
        <div key={w} className="space-y-2">
          <h2 className="text-sm font-semibold">width {w}px</h2>
          <div className="flex gap-6">
            {TREATMENTS.map((t) => (
              <div key={t} className="space-y-2">
                <p className="text-xs text-muted-foreground">{t}</p>
                {STRINGS.map((s) => (
                  <div
                    key={s}
                    style={{ width: `${w}px` }}
                    className="rounded border border-border p-1"
                  >
                    <code data-verbatim className={`min-w-0 font-mono text-2xs ${t}`}>
                      {s}
                    </code>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

const shared = (client: Parameters<NonNullable<PageCase['seed']>>[0]) => {
  client.setQueryData(fileKeys.gitSource, {
    repo: 'https://github.com/example/konfig-config',
    branch: 'main',
    last_sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  })
}

const DESTINATIONS = ['/profiles', '/agents', '/source', '/documentation']

describe('primitive wrapping quality', () => {
  it.each([
    ['wrap-primitives-desktop', undefined],
    ['wrap-primitives-1024', 1024],
  ])('writes %s', async (name, width) => {
    await writePage(
      {
        name: name as string,
        width: width as number | undefined,
        path: '/profiles/web',
        component: Primitives,
        destinations: DESTINATIONS,
        seed: shared,
      },
      OUT,
    )
  })

  it('writes wrap-breaks', async () => {
    await writePage({ name: 'wrap-breaks', path: '/x', component: Breaks, seed: shared }, OUT)
  })

  it('writes wrap-titles-desktop', async () => {
    await writePage(
      {
        name: 'wrap-titles-desktop',
        path: '/agents/web-01',
        component: Titles,
        destinations: DESTINATIONS,
        seed: shared,
      },
      OUT,
    )
  })
})
