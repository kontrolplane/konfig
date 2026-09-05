import { describe as group, expect, it } from 'vitest'
import { describe, parseReport, summarise } from './dryrun'
import type { Task } from '@/lib/api/types'

const task = (result: string, status: Task['status'] = 'completed'): Task => ({
  id: 'task',
  agent_id: 'agent',
  task_type: 'state',
  payload: {},
  status,
  result,
  created_at: '2026-08-15T10:00:00Z',
})

const CHANGED = `summary: 1 changed, 0 failed, 0 skipped, 1 unchanged
file.motd: would change
@@ -1,1 +1,1 @@
-old
+new
package.nginx: unchanged`

group('parseReport', () => {
  it('attaches a diff to the resource that owns it', () => {
    const outcomes = parseReport(CHANGED)
    expect(outcomes).toHaveLength(2)
    expect(outcomes[0].resource).toBe('file.motd')
    expect(outcomes[0].diff).toContain('+new')
    expect(outcomes[1].resource).toBe('package.nginx')
    expect(outcomes[1].diff).toBeUndefined()
  })

  it('skips the summary header, which is not a resource', () => {
    expect(parseReport(CHANGED).some((outcome) => outcome.resource.includes('summary'))).toBe(false)
  })
})

// summarise answers the question a fleet dry run is opened for: a PR is open, 43
// hosts match, and does this change 43 motd files or restart 43 nginxes. Two
// rows, not 86 - one per distinct outcome, the larger group first so the
// exception stands out beneath it. An agent counts as returned only once it
// has, so the progress reads honestly while a fleet-wide run is still
// landing.
group('summarise', () => {
  it('collapses identical outcomes across the fleet', () => {
    const reports = Array.from({ length: 43 }, (_, i) => ({
      agentId: `web-${i}`,
      task: task(CHANGED),
    }))

    const summary = summarise(reports)

    expect(summary.returned).toBe(43)
    expect(summary.outcomes).toHaveLength(2)
    expect(summary.outcomes[0].resource).toBe('file.motd')
    expect(summary.outcomes[0].agents).toHaveLength(43)
    expect(describe(summary.outcomes[0], 43)).toBe('file.motd: would change on all 43 agents')
  })

  it('splits the host whose diff differs, which is the one worth looking at', () => {
    const odd = `summary: 1 changed, 0 failed, 0 skipped, 0 unchanged
file.motd: would change
@@ -1,1 +1,1 @@
-old
+something else`

    const summary = summarise([
      { agentId: 'web-01', task: task(CHANGED) },
      { agentId: 'web-02', task: task(CHANGED) },
      { agentId: 'web-03', task: task(odd) },
    ])

    const motd = summary.outcomes.filter((outcome) => outcome.resource === 'file.motd')
    expect(motd).toHaveLength(2)
    expect(motd[0].agents).toEqual(['web-01', 'web-02'])
    expect(motd[1].agents).toEqual(['web-03'])
  })

  it('leads with changes rather than no-ops', () => {
    const summary = summarise([{ agentId: 'web-01', task: task(CHANGED) }])
    expect(summary.outcomes[0].verdict).toContain('would change')
    expect(summary.outcomes[1].verdict).toBe('unchanged')
  })

  it('names the agents whose dry run failed outright', () => {
    const summary = summarise([
      { agentId: 'web-01', task: task(CHANGED) },
      { agentId: 'web-02', task: { ...task(''), status: 'failed', result: undefined } },
    ])
    expect(summary.failed).toEqual(['web-02'])
    expect(summary.returned).toBe(2)
  })

  it('ignores an agent that has not answered yet', () => {
    const summary = summarise([
      { agentId: 'web-01', task: task(CHANGED) },
      { agentId: 'web-02', task: { ...task(''), status: 'running' } },
      { agentId: 'web-03' },
    ])
    expect(summary.returned).toBe(1)
  })
})
