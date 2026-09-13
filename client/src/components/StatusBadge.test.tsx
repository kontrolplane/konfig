import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentStatus, OrchestrationRunStatus, StepStatus, TaskStatus } from '@/lib/api/types'
import {
  RunStatusBadge,
  StatusBadge,
  StatusDot,
  StepStatusBadge,
  outcomeVariant,
} from './StatusBadge'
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
  // event stream carries statuses nothing here has heard of. Neutral says
  // nothing, which is honest; the solid default pill would say something wrong.
  it('falls back to neutral for a status it does not know', () => {
    expect(outcomeVariant('', false)).toBe('secondary')
    expect(outcomeVariant('quiesced', false)).toBe('secondary')
    expect(outcomeVariant('RUNNING', false)).toBe('secondary')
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
  })

  // Hue is not a channel on its own. Three identical circles in three colours
  // are one circle to an operator who cannot separate them, and the sr-only word
  // and the tooltip do not help someone who can see the list perfectly well.
  // Fill is the channel that survives greyscale: solid, hollow, haloed.
  it('separates the three in greyscale, not only by hue', () => {
    // Hollow: nothing filled in, which is what "not connected" looks like.
    expect(dot('offline')).toContain('bg-transparent')
    expect(dot('offline')).toContain('border-muted-foreground')
    expect(dot('online')).not.toContain('bg-transparent')
    // A halo you can actually see, against online's barely-there one.
    expect(dot('unreachable')).toContain('ring-warning/50')
    expect(dot('online')).toContain('ring-success/20')
  })
})
