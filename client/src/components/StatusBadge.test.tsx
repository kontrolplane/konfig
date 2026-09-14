import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentStatus, OrchestrationRunStatus, StepStatus, TaskStatus } from '@/lib/api/types'
import { RunStatusBadge, StatusBadge, StatusDot, StepStatusBadge } from './StatusBadge'
// From the sibling rather than through StatusBadge's re-export: the re-export
// is gone, because a lowercase value export beside a component costs the whole
// file its refresh boundary (this repo's eslint allows a constant, not a
// function), and once every feature had moved to the sibling this test was the
// only thing keeping the compat path alive.
import { outcomeVariant } from '@/components/status-variant'
import { TooltipProvider } from '@/components/ui/tooltip'

// One mapping, one answer. These maps used to live inline on three pages, two of
// which reached for `destructive` where the third used `error` - variants that
// render near-identically today, which is exactly what made the drift invisible.
// The unions are enumerated by hand here on purpose: if a status is added to
// pkg/types, this file is a compile error naming the map that has to learn about
// it, which is the same guarantee the `Record<Union, …>` gives the component.

// The Badge primitive stamps data-variant, so the mapping can be asserted
// without pinning the Tailwind classes that variant happens to expand to - the
// tokens are free to be retuned, the mapping is not.
function variantOf(markup: string): string | undefined {
  return /data-variant="([a-z]+)"/.exec(markup)?.[1]
}

const AGENT_STATUSES: AgentStatus[] = ['online', 'offline', 'unreachable']
const TASK_STATUSES: TaskStatus[] = ['pending', 'running', 'completed', 'failed']
const RUN_STATUSES: OrchestrationRunStatus[] = ['running', 'succeeded', 'failed']
const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'succeeded', 'failed', 'skipped']

describe('StatusBadge', () => {
  it('maps every agent and task status to an outcome variant', () => {
    const expected: Record<AgentStatus | TaskStatus, string> = {
      online: 'success',
      // Desired state is persisted and re-issued on reconnect, so an offline
      // agent wants nobody's attention: neutral, not a warning.
      offline: 'secondary',
      // Enrolled and not answering over nats. The one agent state that does.
      unreachable: 'warning',
      pending: 'secondary',
      running: 'info',
      completed: 'success',
      failed: 'error',
    }

    for (const status of [...AGENT_STATUSES, ...TASK_STATUSES]) {
      expect(variantOf(renderToStaticMarkup(<StatusBadge status={status} />))).toBe(
        expected[status],
      )
    }
  })

  // `default` is the solid primary pill, which carries no outcome meaning at
  // all. Any status landing on it is a mapping that was never filled in, so no
  // status in either union may resolve to it.
  it('never falls through to the meaningless default pill', () => {
    for (const status of [...AGENT_STATUSES, ...TASK_STATUSES]) {
      expect(variantOf(renderToStaticMarkup(<StatusBadge status={status} />))).not.toBe('default')
    }
  })

  // Hue only reinforces; the word is the label. An operator who cannot separate
  // amber from green still has to be able to read the fleet.
  it('states the status in words, not only in colour', () => {
    for (const status of [...AGENT_STATUSES, ...TASK_STATUSES]) {
      expect(renderToStaticMarkup(<StatusBadge status={status} />)).toContain(`>${status}<`)
    }
  })

  // The three statuses that decide whether an operator gets out of bed have to
  // be told apart by something other than the word, or the colour is doing no
  // work at all. Asserted as a set rather than pairwise so adding a fourth
  // outcome hue cannot quietly collide with an existing one.
  it('gives the actionable agent states distinct hues', () => {
    const variants = AGENT_STATUSES.map((status) =>
      variantOf(renderToStaticMarkup(<StatusBadge status={status} />)),
    )
    expect(new Set(variants).size).toBe(AGENT_STATUSES.length)
  })
})

describe('RunStatusBadge', () => {
  it('maps every run status, with failure on `error` rather than `destructive`', () => {
    const expected: Record<OrchestrationRunStatus, string> = {
      running: 'info',
      succeeded: 'success',
      failed: 'error',
    }

    for (const status of RUN_STATUSES) {
      const markup = renderToStaticMarkup(<RunStatusBadge status={status} />)
      expect(variantOf(markup)).toBe(expected[status])
      expect(markup).toContain(`>${status}<`)
    }
  })
})

describe('StepStatusBadge', () => {
  it('maps every step status, including the two neutral ones', () => {
    const expected: Record<StepStatus, string> = {
      pending: 'secondary',
      running: 'info',
      succeeded: 'success',
      failed: 'error',
      // A step that was skipped had nothing to do; it is not an outcome to
      // chase, so it reads neutral rather than as a warning.
      skipped: 'secondary',
    }

    for (const status of STEP_STATUSES) {
      const markup = renderToStaticMarkup(<StepStatusBadge status={status} />)
      expect(variantOf(markup)).toBe(expected[status])
      expect(markup).toContain(`>${status}<`)
    }
  })
})

// The same mapping for a status that arrived as a free-form string off the event
// stream, where the typed badges cannot be used.
describe('outcomeVariant', () => {
  it('agrees with the typed badges for every status they both know', () => {
    expect(outcomeVariant('running', false)).toBe('info')
    expect(outcomeVariant('succeeded', false)).toBe('success')
    expect(outcomeVariant('completed', false)).toBe('success')
    expect(outcomeVariant('pending', false)).toBe('secondary')
    expect(outcomeVariant('skipped', false)).toBe('secondary')
    expect(outcomeVariant('failed', true)).toBe('error')
  })

  // The agreement above, proved rather than sampled. The typed badges and the
  // free-form path share one table now; this is what would catch them being
  // split back into two that disagree about a word both unions carry.
  it('agrees with the typed badges for every status in every union', () => {
    for (const status of [...AGENT_STATUSES, ...TASK_STATUSES]) {
      expect(outcomeVariant(status, false)).toBe(
        variantOf(renderToStaticMarkup(<StatusBadge status={status} />)),
      )
    }
    for (const status of RUN_STATUSES) {
      expect(outcomeVariant(status, false)).toBe(
        variantOf(renderToStaticMarkup(<RunStatusBadge status={status} />)),
      )
    }
    for (const status of STEP_STATUSES) {
      expect(outcomeVariant(status, false)).toBe(
        variantOf(renderToStaticMarkup(<StepStatusBadge status={status} />)),
      )
    }
  })

  // The controlplane's own vocabulary, pinned whole. `converged` is not a status
  // field - it is a gate's wait-for target and the word the events feed prints
  // for a converge with nothing to report - and it has to read as clean rather
  // than as a word this console has never heard of.
  it('maps the agent statuses the event stream carries', () => {
    expect(outcomeVariant('online', false)).toBe('success')
    expect(outcomeVariant('offline', false)).toBe('secondary')
    expect(outcomeVariant('unreachable', false)).toBe('warning')
    expect(outcomeVariant('converged', false)).toBe('success')
  })

  // `error` and `destructive` render near-identically today. Retune either one
  // and half the console's failures change colour, which is why the choice is
  // asserted rather than left to whichever the next call site reaches for.
  it('calls a failure `error`, never `destructive`', () => {
    expect(outcomeVariant('failed', true)).toBe('error')
    expect(outcomeVariant('succeeded', true)).toBe('error')
    expect(outcomeVariant('anything at all', true)).toBe('error')
  })

  // The failed flag is the controlplane's own verdict and it wins: a step that
  // reports "succeeded" alongside failed=true is a failure, and reading it as a
  // success is the one mistake this function must not make.
  it('lets the failed flag override the status word', () => {
    expect(outcomeVariant('running', true)).toBe('error')
    expect(outcomeVariant('completed', true)).toBe('error')
  })

  // The whole reason this function exists rather than an index into a map: the
  // event stream carries statuses nothing here has heard of.
  //
  // It used to answer `secondary` for those, which is the same grey `pending`,
  // `offline` and `skipped` use - all three of which are statements that
  // nothing is wrong. An unrecognised status borrowing a deliberate all-clear's
  // pill is the failure mode this component exists to avoid, so it now answers
  // the one untinted variant instead. Changed deliberately, and asserted as
  // "distinct from every reading we do have" rather than as a literal, so the
  // property survives whichever variant carries it.
  it('reads an unknown status as neither an outcome nor an all-clear', () => {
    const known = [
      ...AGENT_STATUSES,
      ...TASK_STATUSES,
      ...RUN_STATUSES,
      ...STEP_STATUSES,
      'converged',
    ].map((status) => outcomeVariant(status, false))

    for (const unknown of ['quiesced', 'RUNNING', 'draining', '', 'no-op', 'drifting']) {
      expect(known).not.toContain(outcomeVariant(unknown, false))
    }
  })

  it('reads an unknown status as the untinted outline pill', () => {
    expect(outcomeVariant('quiesced', false)).toBe('outline')
    // Case-sensitive on purpose: the wire is lowercase, and quietly
    // canonicalising would make a genuinely wrong value look understood.
    expect(outcomeVariant('RUNNING', false)).toBe('outline')
    // "nothing was said" and "something was said that I cannot read" are the
    // same claim on the console's part.
    expect(outcomeVariant('', false)).toBe('outline')
    // Still not the solid default pill, which means nothing at all.
    expect(outcomeVariant('quiesced', false)).not.toBe('default')
  })

  // A bare object literal carries Object.prototype, so a lookup keyed straight
  // off the wire answers `toString` with a function and the unknown branch never
  // runs. These are the words an attacker or a buggy publisher gets for free.
  it('does not mistake a prototype member for a status', () => {
    for (const key of ['toString', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf']) {
      expect(outcomeVariant(key, false)).toBe('outline')
    }
  })
})

describe('StatusDot', () => {
  const dot = (status: AgentStatus) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <StatusDot status={status} />
      </TooltipProvider>,
    )

  // Dropping the badge drops the word that carried the meaning. Colour alone
  // does not survive a monochrome display or a colour-blind operator, and the
  // tooltip panel is not in static markup (Radix renders it on open) and is
  // switchable off besides - so the sr-only text is the whole accessible
  // read-out and must be there for every status.
  it('states the status for assistive technology', () => {
    for (const status of AGENT_STATUSES) {
      expect(dot(status)).toContain(`<span class="sr-only">${status}</span>`)
    }
  })

  // The coloured circle is decoration on top of that text. Left in the
  // accessibility tree it is announced as an unlabelled graphic, which is noise
  // beside the word it duplicates.
  it('keeps the circle itself out of the accessibility tree', () => {
    expect(dot('online')).toContain('aria-hidden')
  })

  it('carries a distinct treatment per status, through the shared tokens', () => {
    expect(dot('online')).toContain('bg-success')
    expect(dot('unreachable')).toContain('bg-warning')
    // Offline is deliberately not a hue: nothing is wrong and nothing is
    // wanted from the operator, so it must not read as an alert colour.
    expect(dot('offline')).not.toContain('bg-warning')
    expect(dot('offline')).not.toContain('bg-success')
    expect(dot('offline')).toContain('bg-muted-foreground')
  })

  // Unreachable through the type, which is why it is cast here. Worth pinning
  // anyway: without the fallback, a status added to pkg/types but not to the map
  // renders a dot with no fill - an invisible light beside a hostname, which an
  // operator scanning 200 rows reads as "nothing to see here". A hollow ring is
  // visibly not one of the three real states.
  it('renders a visible dot for a status added upstream and not mapped here', () => {
    const markup = dot('quiesced' as AgentStatus)
    expect(markup).toContain('bg-transparent')
    expect(markup).toContain('ring-muted-foreground')
    // And not the fill offline uses: an unmapped status must not read as a host
    // that is merely disconnected and fine.
    expect(markup).not.toContain('bg-muted-foreground')
    expect(markup).not.toContain('bg-success')
    expect(markup).not.toContain('bg-warning')
    // And the word still arrives, which is the half that actually informs.
    expect(markup).toContain('<span class="sr-only">quiesced</span>')
  })
})
