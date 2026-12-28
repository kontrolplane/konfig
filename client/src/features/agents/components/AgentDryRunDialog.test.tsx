import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { AgentDryRunDialog, DryRunNotice } from './AgentDryRunDialog'
import { AgentDryRunReport } from './AgentDryRunReport'

// A dry run renders what *would* change and dispatches nothing. Its report is
// byte-identical in shape to a real converge's - the same summary header, the
// same per-resource lines, the same diffs - so the only thing between "your host
// now looks like this" and "your host would look like this" is the tense of a
// verb inside a scroll box, written by the agent rather than by this console.
//
// That is not enough. An operator who opens this, scrolls a page of changes and
// closes it has to have been told, on the surface, that none of it happened.
//
// The notice is asserted on its own because the dialog body lives inside a Radix
// portal: there is no DOM in this test run, so a render of AgentDryRunDialog
// sees the trigger button and nothing else.

describe('the notice above a dry-run report', () => {
  const notice = renderToStaticMarkup(<DryRunNotice />)
  const text = notice
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  it('says nothing was applied, in as many words', () => {
    expect(text).toContain('this is a preview')
    expect(text).toContain('nothing below has been applied to this host')
  })

  // The readings it must not be mistakable for. Every one of these is a sentence
  // a converge report is entitled to; none of them is one a preview may borrow.
  it('claims no work in the past tense', () => {
    for (const claim of ['applied to', 'converged', 'has been changed', 'was applied', 'updated']) {
      expect(text.replace('nothing below has been applied to this host', '')).not.toContain(claim)
    }
  })

  it('is tinted from a token that resolves in both themes, not a raw palette class', () => {
    expect(notice).toContain('text-info')
    expect(notice).toContain('bg-info/10')
    expect(notice).not.toMatch(/(text|bg|border)-(blue|amber|green|red|emerald)-\d/)
  })

  // §2: the eye icon repeats what the sentence says, so it is decoration.
  it('hides its icon from assistive technology', () => {
    expect(notice).toContain('aria-hidden="true"')
  })
})

describe('the dry-run trigger', () => {
  function trigger() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AgentDryRunDialog agentId="a-1" />
      </QueryClientProvider>,
    )
  }

  // The dialog is a portal and renders nothing here, so this is the half of the
  // component that is assertable: the control that dispatches, at rest.
  it('offers a dry run and is not busy before one is asked for', () => {
    const markup = trigger()

    expect(markup).toContain('dry run')
    expect(markup).not.toContain('starting dry run')
    // Neither disabled nor aria-busy until a dispatch is in flight - the pair §7
    // asks for, and the pair that stops a held Enter dispatching twice. The
    // attribute is matched as `disabled=""`, which is how React renders the
    // boolean: a bare `disabled` also appears inside the button's own
    // `disabled:opacity-50` class string.
    expect(markup).not.toContain('disabled=""')
    expect(markup).toContain('aria-busy="false"')
    expect(markup).not.toContain('aria-busy="true"')
  })
})

// The report body is split into its own lazily loaded module, and the poll
// moved in with it. Asserted directly because the dialog around it is a portal:
// this is the half of the split that a server render can reach.
describe('the lazily loaded dry-run report', () => {
  function report(props: { taskId?: string; starting: boolean }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AgentDryRunReport taskId={props.taskId} starting={props.starting} />
      </QueryClientProvider>,
    )
  }

  // While the dispatch is on the wire there is no task id yet, and the body
  // must read as a run in flight - the same line the Suspense fallback draws -
  // rather than as a failure or an empty report.
  it('reads as in flight while the dispatch is still being sent', () => {
    const markup = report({ starting: true })
    expect(markup).toContain('role="status"')
    expect(markup).toContain('running dry run')
  })
})
