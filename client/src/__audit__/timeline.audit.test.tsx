import { describe, it } from 'vitest'
import { writePage, type PageCase } from './harness'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'

// ConvergeTimeline on its own, because the thing under test is how much of the
// panel's width the rails use - and on the dashboard that panel is a narrow
// grid cell, so the waste was a large fraction of it.
const OUT = process.env.AUDIT_OUT ?? '/tmp/konfig-audit'

const now = Date.parse('2026-09-14T12:00:00Z')

const marks: ConvergeMark[] = Array.from({ length: 18 }, (_, i) => ({
  id: `m-${i}`,
  agent: ['web-edge-07.eu-central-1.prod.internal', 'db-01.eu-central-1', 'cache-02'][i % 3],
  time: new Date(now - i * 7 * 60 * 1000).toISOString(),
  changed: i % 5 === 0 ? 3 : 0,
  failed: i % 7 === 0 ? 1 : 0,
  unchanged: 12,
}))

const cases: { name: string; node: () => React.ReactElement; width?: number }[] = [
  { name: 'timeline-empty', node: () => <ConvergeTimeline marks={[]} /> },
  { name: 'timeline-empty-narrow', node: () => <ConvergeTimeline marks={[]} />, width: 420 },
  { name: 'timeline-pending', node: () => <ConvergeTimeline marks={[]} isPending /> },
  { name: 'timeline-error', node: () => <ConvergeTimeline marks={[]} isError /> },
  { name: 'timeline-data', node: () => <ConvergeTimeline marks={marks} /> },
  { name: 'timeline-data-narrow', node: () => <ConvergeTimeline marks={marks} />, width: 420 },
]

describe('converge timeline width', () => {
  it.each(cases.map((c) => [c.name, c] as const))('writes %s', async (_name, c) => {
    const page: PageCase = {
      name: c.name,
      path: '/',
      component: c.node,
      width: c.width,
    }
    await writePage(page, OUT)
  })
})
