import { describe, it } from 'vitest'
import { writePage, LONG, type PageCase } from './harness'
import type { AuditEntry } from '@/lib/api/types'
import { auditKeys } from '@/features/audit/queries'
import { userKeys } from '@/features/account/queries'
import { View as Audit } from '@/features/audit/views/View'

// Writes the audit page to .html for a WebKit render. Not an assertion test:
// the output is looked at. See harness.tsx for why.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

// The page's unfiltered default, which is what renders on arrival.
const DEFAULT = auditKeys.list({ action: undefined, since: undefined, limit: 25, offset: 0 })

const entry = (over: Partial<AuditEntry>): AuditEntry =>
  ({
    id: crypto.randomUUID(),
    organisation_id: 'org-1',
    actor_kind: 'user',
    actor_id: 'u-1',
    actor_label: LONG.name,
    action: LONG.action,
    target: LONG.hostname,
    outcome: 'success',
    created_at: '2026-09-14T08:14:22Z',
    ...over,
  }) as AuditEntry

// Deliberately adversarial-but-real: the detail maps are what the controlplane
// actually records, and they are the widest thing on the row.
const entries: AuditEntry[] = [
  entry({ detail: { selector: LONG.selector, host: LONG.hostname } }),
  entry({ action: 'agent.deregistered', outcome: 'denied', detail: { reason: LONG.error } }),
  entry({ action: 'file.deleted', target: LONG.path, detail: { sha: LONG.sha } }),
  entry({
    action: 'organisation.agent_token_regenerated',
    actor_kind: 'system',
    actor_label: undefined,
    outcome: 'failure',
    detail: { command: LONG.command },
  }),
  entry({ action: 'profile.applied', target: LONG.module, detail: { cve: LONG.cve } }),
]

const base: Omit<PageCase, 'name' | 'width'> = {
  path: '/audit',
  component: Audit,
  destinations: ['/agents', '/agents/$agentId', '/access/organisation', '/documentation'],
  seed: (client) => {
    client.setQueryData(userKeys.current, { id: 'u-1', role: 'owner' })
    client.setQueryData(DEFAULT, { entries, total: entries.length })
  },
}

describe('audit page layout', () => {
  it.each([
    ['audit-desktop', undefined],
    ['audit-narrow', 560],
  ])('writes %s', async (name, width) => {
    await writePage({ ...base, name: name as string, width: width as number | undefined }, OUT)
  })
})

// ---------------------------------------------------------------- typical rows
//
// §8: the fixture above is adversarial by design, and it only ever proved that
// a pathological entry is not clipped. It cannot answer the opposite question -
// whether a *typical* entry still sits on one line - because every row in it is
// long. This is the fleet content an operator actually has, with one long row
// at the end for contrast.
// The actions and detail keys the controlplane actually writes, not invented
// ones. The first version of this fixture used `organisation.member_role_updated`,
// `file.deleted`, `package.installed` and friends - none of which konfig records.
// That is not a cosmetic inaccuracy: at 32 characters the fake action was 2.4x
// the widest real one (`orchestration.run`), so the action column claimed ~180px
// it will never need in production and every judgement about the other five
// columns was made against a table that cannot occur. Actions are AUDIT_ACTIONS
// from audit.ts; detail keys are the ones the Go recorder passes
// (internal/controlplane/*.go: job_id, function, targets, run_id, steps, cron,
// agents, bytes, converged, value_key, error).
const typical: AuditEntry[] = [
  entry({
    action: 'run.command',
    actor_label: 'Ada Lovelace',
    target: 'cache-03',
    detail: { command: 'systemctl restart traefik', targets: 12 },
  }),
  entry({
    action: 'agent.converge',
    actor_kind: 'system',
    actor_label: 'schedule nightly-patch',
    target: 'web-01',
    detail: { converged: true, tasks: 4 },
  }),
  entry({
    action: 'gitsource.sync',
    actor_kind: 'system',
    actor_label: undefined,
    target: 'fleet/production',
    detail: { bytes: 48213 },
  }),
  entry({
    action: 'orchestration.run',
    actor_label: 'levi@example.test',
    target: 'rolling-restart',
    detail: { run_id: '9c1f4a2e-77b1-4d0a-9e3f-5b8c2d6a1f04', steps: 3 },
  }),
  entry({
    action: 'profile.converge',
    actor_label: 'Ada Lovelace',
    target: 'web-tier',
    detail: { agents: 12 },
  }),
  // A denial, which is the entry a review is scanning for, and the one action
  // that records no detail at all.
  entry({ action: 'agent.delete', outcome: 'denied', target: 'db-02.eu-west-1' }),
  entry({
    action: 'secrets.reveal',
    actor_label: 'levi.van.noort@example.test',
    outcome: 'failure',
    target: 'database/password',
    detail: { value_key: 'database/password', error: 'no grant for this organisation' },
  }),
  // The one long row, for contrast: this is the fallback working, not a defect.
  entry({ action: 'run.function', detail: { selector: LONG.selector, host: LONG.hostname } }),
]

const typicalCase: Omit<PageCase, 'name' | 'width'> = {
  ...base,
  seed: (client) => {
    client.setQueryData(userKeys.current, { id: 'u-1', role: 'owner' })
    client.setQueryData(DEFAULT, { entries: typical, total: typical.length })
  },
}

describe('audit page wrapping quality', () => {
  it.each([
    ['audit-typical-desktop', undefined],
    ['audit-typical-1024', 1024],
  ])('writes %s', async (name, width) => {
    await writePage(
      { ...typicalCase, name: name as string, width: width as number | undefined },
      OUT,
    )
  })
})
