import { describe as group, expect, it } from 'vitest'
import { describe, nothingWouldChange, parseReport, summarise } from './dryrun'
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

  // An agent upgrades on its own schedule, so this parser is always reading a
  // report that may have been written by a newer build than the console. The
  // sixteen kinds that exist today are all letters and underscores, and the
  // pattern was written to match exactly that - so the first kind with a digit
  // in it would have been dropped, and a resource dropped from the report is a
  // resource the summary says nothing about. On a dry run that reads as a host
  // with nothing to do.
  it('reads a resource kind this build has never heard of', () => {
    const outcomes = parseReport(`summary: 1 changed, 0 failed, 0 skipped, 0 unchanged
ipv6_route.default: would create
s3_object.backup: would upload`)

    expect(outcomes.map((outcome) => outcome.resource)).toEqual([
      'ipv6_route.default',
      's3_object.backup',
    ])
  })

  // The other half of allowing digits into the kind: a diff's removal line is
  // "-old.value: x", which is itself a "<kind>.<name>: <verdict>" shape. Testing
  // the resource pattern first would lift that line out of the diff it belongs to
  // and invent a resource out of the contents of a file.
  it('does not read a diff line as a resource of its own', () => {
    const outcomes = parseReport(`file.app_config: would change
@@ -1,2 +1,2 @@
-log.level: debug
+log.level: info`)

    expect(outcomes).toHaveLength(1)
    expect(outcomes[0].resource).toBe('file.app_config')
    expect(outcomes[0].diff).toContain('-log.level: debug')
    expect(outcomes[0].diff).toContain('+log.level: info')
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

// Everything below is one property: the mapping is total, and where it cannot
// read an answer it says so rather than falling through to a reading that means
// "this host is in sync". A console is months older than the agents it reads,
// and an operator who is told nothing would change stops looking.
group('summarise is total', () => {
  // internal/agent/ emits two dozen dry-run verdicts - "would install", "would
  // create", "would mount", "would set and persist" - and the ordering knew two
  // of them. Everything else sorted with the no-ops, so a dry run that would
  // install a package on every host in the fleet showed the resources it would
  // leave alone first and the one change below them.
  it('leads with a change whose verdict is not one of the two it used to know', () => {
    const report = `summary: 1 changed, 0 failed, 0 skipped, 2 unchanged
file.motd: unchanged
package.nginx: would install
service.sshd: unchanged`

    const summary = summarise([{ agentId: 'web-01', task: task(report) }])

    expect(summary.outcomes[0].resource).toBe('package.nginx')
    expect(summary.outcomes[0].verdict).toBe('would install')
  })

  // The unknown case, and the direction it has to fail in. A verdict this build
  // cannot classify ranks with the changes, so it is read; ranking it with the
  // no-ops would bury it under the resources that are fine on the strength of a
  // word nobody recognised.
  it('ranks a verdict it cannot classify with the changes, not with the no-ops', () => {
    const report = `summary: 0 changed, 0 failed, 0 skipped, 2 unchanged
file.motd: unchanged
container.api: would quarantine and re-pull`

    const summary = summarise([{ agentId: 'web-01', task: task(report) }])

    expect(summary.outcomes[0].resource).toBe('container.api')
    expect(nothingWouldChange(summary)).toBe(false)
  })

  // A failure sorted below the resources that were fine, which is the same bug
  // at the other end of the scale: the one resource the run could not evaluate
  // was the last thing on the list.
  it('leads with a resource the run could not evaluate', () => {
    const report = `summary: 0 changed, 1 failed, 1 skipped, 1 unchanged
file.motd: unchanged
service.nginx: skipped (requisite file.conf failed)
file.conf: failed (permission denied)`

    const summary = summarise([{ agentId: 'web-01', task: task(report) }])

    expect(summary.outcomes.map((outcome) => outcome.resource)).toEqual([
      'file.conf',
      'service.nginx',
      'file.motd',
    ])
  })

  // The reading this whole group exists for. An agent that answered with
  // something unparseable contributed no outcomes at all, and an empty
  // `outcomes` is what ProfileDryRunDialog renders as "nothing would change:
  // every resource is already in its desired state". So a host answering in a
  // shape the console could not read was reported as a host in sync.
  it('names the agent whose answer it could not read rather than reading it as no changes', () => {
    const summary = summarise([
      { agentId: 'web-01', task: task('resources: 3 evaluated, 1 pending approval') },
    ])

    expect(summary.returned).toBe(1)
    expect(summary.outcomes).toHaveLength(0)
    expect(summary.unreadable).toEqual(['web-01'])
    expect(nothingWouldChange(summary)).toBe(false)
  })

  // A terminal task carrying no report at all - an agent that dropped off
  // mid-run - is the same shape of unknown, and TestReport already refuses to
  // read it as a quiet run for the same reason.
  it('does not read an empty report as nothing to do', () => {
    const summary = summarise([{ agentId: 'web-01', task: task('') }])

    expect(summary.unreadable).toEqual(['web-01'])
    expect(nothingWouldChange(summary)).toBe(false)
  })

  // The status field's own totality. It was read as a denylist - anything that
  // is not completed or failed is still running - so a status a newer agent
  // introduces left the run at "0 of 43 reported" forever, with a spinner and no
  // way to learn that every host had in fact answered.
  it('counts a terminal status it does not know as returned, not as still running', () => {
    const summary = summarise([
      { agentId: 'web-01', task: { ...task(''), status: 'cancelled' as Task['status'] } },
    ])

    expect(summary.returned).toBe(1)
    expect(summary.unreadable).toEqual(['web-01'])
  })

  // And the reading is still reachable when it is true: somebody answered,
  // everybody who answered was read, and every reading was a no-op.
  it('says nothing would change only when every answer was read and every reading was a no-op', () => {
    const quiet = `summary: 0 changed, 0 failed, 0 skipped, 2 unchanged
file.motd: unchanged
package.nginx: unchanged (creates exists)`

    expect(nothingWouldChange(summarise([{ agentId: 'web-01', task: task(quiet) }]))).toBe(true)

    // Nobody has answered yet is not the same fact, and it holds no outcomes
    // either - which is exactly how it used to read as a fleet in sync.
    expect(
      nothingWouldChange(
        summarise([{ agentId: 'web-01', task: { ...task(''), status: 'running' } }]),
      ),
    ).toBe(false)

    // Neither is a fleet where the run itself failed.
    expect(
      nothingWouldChange(
        summarise([
          { agentId: 'web-01', task: task(quiet) },
          { agentId: 'web-02', task: { ...task(''), status: 'failed', result: undefined } },
        ]),
      ),
    ).toBe(false)
  })
})
