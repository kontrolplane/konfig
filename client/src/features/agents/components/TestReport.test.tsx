import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { Task } from '@/lib/api/types'
import { TestReport } from './TestReport'

// The dry-run dialog opens before there is anything to put in it: the task is
// dispatched over nats, picked up by one host, and answered several seconds
// later. So this component spends most of its visible life in a state that is
// not the report, and each of those states is a different thing to tell an
// operator who is waiting on a machine.
//
// The one they must never be conflated with is a request that failed. A poll
// that cannot reach the controlplane leaves no task behind, which is exactly
// what a run still in flight looks like from here - and a dialog that spins
// forever over a dry run that already finished is the console inventing a
// state the fleet is not in.

const task = (fields: Partial<Task>): Task => ({
  id: 't1',
  agent_id: 'a-1',
  task_type: 'state',
  payload: {},
  status: 'completed',
  created_at: '2026-01-01T00:00:00Z',
  ...fields,
})

const REPORT = [
  'summary: 0 changed, 0 failed, 0 skipped, 2 unchanged',
  'file.motd: would change',
  'package.nginx: unchanged',
].join('\n')

function render(props: Parameters<typeof TestReport>[0]): string {
  const markup = renderToStaticMarkup(<TestReport {...props} />)
  // A component that threw renders as an empty string, which would satisfy
  // every negative assertion below without anything having been drawn.
  expect(markup.length).toBeGreaterThan(40)
  return markup
}

function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('a dry run that has not answered yet', () => {
  it('announces the wait rather than leaving the dialog reading as empty', async () => {
    const markup = render({ task: undefined, isLoading: true })

    expect(markup).toContain('role="status"')
    expect(text(markup)).toContain('running dry run')
  })

  // A task nobody has picked up and a task a host is executing are different
  // facts, and at ten seconds in they are the difference between waiting on the
  // fleet and waiting on one machine. Saying "running" for both is a claim
  // about a run that may not have started.
  it('separates a dispatched run from one an agent is running', async () => {
    const waiting = text(render({ task: task({ status: 'pending' }), isLoading: false }))
    const running = text(render({ task: task({ status: 'running' }), isLoading: false }))

    expect(waiting).toContain('waiting for the agent to pick up the dry run')
    expect(running).toContain('running dry run')
    expect(waiting).not.toBe(running)
  })
})

describe('a dry run that could not be read back', () => {
  // The branch order this turns on: `task` is undefined both while the poll is
  // in flight and once it has failed, so asking "is there a task" first reports
  // a failed request as a run still in progress - a spinner that never stops
  // over a machine that is not doing anything.
  it('says the request failed instead of spinning forever', async () => {
    const body = text(render({ task: undefined, isLoading: false, isError: true }))

    expect(body).toContain('the dry run could not be read back')
    expect(body).not.toContain('running dry run')
  })

  // Not a live region: the polling is over by the time this renders, and it is
  // content a reader navigates to rather than an event (§2).
  it('is not announced as an event', async () => {
    expect(render({ task: undefined, isLoading: false, isError: true })).not.toContain('role=')
  })

  // A request still in flight outranks a stale error flag: the dialog is
  // dispatching a second run, not reporting the first one's failure.
  it('defers to a request that is in flight', async () => {
    const body = text(render({ task: undefined, isLoading: true, isError: true }))

    expect(body).toContain('running dry run')
    expect(body).not.toContain('could not be read back')
  })
})

describe('a dry run that answered', () => {
  it('renders the per-resource report and announces that it arrived', async () => {
    const markup = render({ task: task({ result: REPORT }), isLoading: false })
    const body = text(markup)

    expect(body).toContain('file.motd')
    expect(body).toContain('would change')
    expect(body).toContain('the dry run finished')
    expect(body).not.toContain('running dry run')
  })

  it('says so when the run itself failed', async () => {
    const body = text(
      render({
        task: task({
          status: 'failed',
          error: '1 of 2 resource(s) failed',
          result: REPORT,
        }),
        isLoading: false,
      }),
    )

    expect(body).toContain('the dry run failed')
    expect(body).toContain('1 of 2 resource(s) failed')
    // The report survives the failure: a failed run that reads as one line of
    // counts hands an operator a failure with no detail while the detail sits
    // in a field nobody looked at.
    expect(body).toContain('file.motd')
  })

  // A task can reach a terminal state carrying neither result nor error - an
  // agent that dropped off mid-run - and a blank dialog reads as the console
  // having lost the report rather than never having been sent one. It is also
  // not the same reading as a failed request, and the two must not swap.
  it('distinguishes a run that reported nothing from a request that failed', async () => {
    const silent = text(render({ task: task({ result: '' }), isLoading: false }))
    const failed = text(render({ task: undefined, isLoading: false, isError: true }))

    expect(silent).toContain('the dry run finished without a report')
    expect(silent).not.toContain('could not be read back')
    expect(failed).not.toContain('finished without a report')
    expect(silent).not.toBe(failed)
  })
})
