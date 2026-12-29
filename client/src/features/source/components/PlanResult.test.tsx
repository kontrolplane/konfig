import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PlanReport, PlanResource } from '@/lib/api/types'
import { PlanResult } from './PlanResult'

// The plan report is a security boundary, and this file is the assertion that
// holds it.
//
// `konfig plan` reports resources and never their contents, which is what makes
// it safe to paste into a pull request even when a change touches a sealed
// value. The controlplane has the plaintext while it computes the diff - the
// baseline it compares against was dispatched with its secrets already open, so
// a sealed render would report a phantom change on every file that interpolates
// one - and reduces the answer to an id and a verb before it answers. The
// console has to hold the same line, and `renderToStaticMarkup` is the exact
// tool for it: the string it returns is the page source, attributes included, so
// a value hidden in a `title`, a `data-` attribute or a `display:none` pane
// fails here the same way one printed in a paragraph does.

const SECRET = 'hunter2-postgres-password'

// The rendered markup, attributes and all. Deliberately not tag-stripped: the
// leak this file is about is as likely to be in an attribute as in a text node.
const raw = (report: PlanReport) => renderToStaticMarkup(<PlanResult report={report} />)

const text = (report: PlanReport) =>
  raw(report)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()

const report = (overrides: Partial<PlanReport> = {}): PlanReport => ({
  ref: 'main',
  sha: '0123456789abcdef0123456789abcdef01234567',
  agents: [],
  matched: 4,
  changed: 0,
  no_baseline: 0,
  ...overrides,
})

describe('a plan that touches a sealed value', () => {
  // Fields a report does not declare today. Two reasons they are here: a newer
  // controlplane adding a `diff`, a `content` or a `before`/`after` to the wire
  // is exactly how this leak would arrive, and a future edit to this component
  // that renders "whatever else is on the change" would then be caught by a
  // test instead of by a screenshot in a pull request.
  const leaky = report({
    ref: 'feature/Fix-Traefik',
    changed: 1,
    agents: [
      {
        agent_id: 'web-01.EU',
        unchanged: 7,
        changes: [
          {
            id: 'file.app_config',
            action: 'changed',
            ...{ content: SECRET, diff: SECRET, before: SECRET, after: SECRET },
          } as PlanResource,
        ],
        ...{ state: SECRET, rendered: SECRET },
      },
    ],
    ...{ manifest: SECRET },
  })

  it('renders the resource name and nothing of its content', () => {
    const markup = raw(leaky)

    // It rendered - a component that threw would be '' and would satisfy every
    // assertion below without showing a plan at all.
    expect(markup).toContain('file.app_config')
    expect(markup.length).toBeGreaterThan(200)

    expect(markup).not.toContain(SECRET)
    // Not even a fragment of it: a truncated secret is still a secret.
    expect(markup).not.toContain('hunter2')
  })

  it('has no collapsed or hidden pane to hide a payload in', () => {
    const markup = raw(leaky)

    // Hidden with CSS is still in the page source and in every screenshot tool,
    // so the report has no `details`, no `hidden`, and no payload attribute to
    // put a body in.
    expect(markup).not.toContain('<details')
    expect(markup).not.toContain('hidden=""')
    expect(markup).not.toContain('display:none')
    expect(markup).not.toMatch(/data-(content|payload|diff|state)=/)
  })

  // A ref and an agent id are data, and both sit in this panel's own chrome.
  // `code` and the mono span are exempt from index.css' lowercasing for exactly
  // this reason: a branch reported as `feature/fix-traefik` sends an operator
  // looking for a branch that does not exist.
  it('reports the ref and the host with their own casing', () => {
    const markup = text(leaky)

    expect(markup).toContain('feature/Fix-Traefik')
    expect(markup).toContain('web-01.EU')
  })

  // The full sha is in a title so an operator can compare it against the repo;
  // the abbreviated one is what is read. Both are the sha and neither is
  // content.
  it('abbreviates the sha and keeps the full one reachable', () => {
    const markup = raw(report({ changed: 1, agents: leaky.agents }))

    expect(markup).toContain('0123456')
    expect(markup).toContain('title="0123456789abcdef0123456789abcdef01234567"')
  })
})

// The other half of the boundary: what the panel *says* about a report it does
// not fully understand. A plan is what a pull-request gate is staked on, so
// every reading that is not "this fleet is converged" has to be distinguishable
// from the one that is.
describe('the four readings', () => {
  const clean = report()
  const changes = report({
    changed: 1,
    agents: [
      { agent_id: 'web-01', unchanged: 2, changes: [{ id: 'package.curl', action: 'added' }] },
    ],
  })
  const incomplete = report({
    no_baseline: 1,
    agents: [{ agent_id: 'web-02', unchanged: 0, changes: [], error: 'never converged' }],
  })
  const noAgents = report({ matched: 0 })

  it('reads a converged fleet as clean', () => {
    const markup = text(clean)

    expect(markup).toContain('no changes')
    expect(markup).toContain('every agent is already converged')
  })

  it('never reads a fleet it did not compare as clean', () => {
    const markup = text(noAgents)

    expect(markup).toContain('nothing to compare')
    expect(markup).not.toContain('no changes')
    expect(markup).not.toContain('already converged')
    expect(markup).not.toBe(text(clean))
  })

  it('never reads an agent it could not plan as clean', () => {
    const markup = text(incomplete)

    expect(markup).toContain('incomplete')
    expect(markup).toContain('could not be planned')
    expect(markup).not.toContain('no changes')
    expect(markup).not.toContain('already converged')
  })

  it('reads a plan with changes as changes', () => {
    const markup = text(changes)

    expect(markup).toContain('would change')
    expect(markup).toContain('package.curl')
    expect(markup).not.toContain('no changes')
    expect(markup).not.toContain('already converged')
  })

  // The one that would be a silently wrong pull-request gate: a verb this build
  // has never seen must render as a change it cannot describe, not as a clean
  // plan and not as a modification it is guessing at.
  it('does not read an action it does not understand as no changes', () => {
    const unknown = report({
      // `changed: 0` on purpose: the summary and the evidence disagree, and the
      // evidence wins.
      changed: 0,
      agents: [
        {
          agent_id: 'web-01',
          unchanged: 0,
          changes: [{ id: 'cronjob.backup', action: 'rotated' as PlanResource['action'] }],
        },
      ],
    })
    const markup = text(unknown)

    expect(markup).toContain('would change')
    expect(markup).toContain('cronjob.backup')
    // Named as it arrived, for a screen reader as well as on screen, and drawn
    // with the marker that claims nothing.
    expect(markup).toContain('rotated')
    expect(markup).toContain('?')
    expect(markup).not.toContain('no changes')
    expect(markup).not.toContain('already converged')
  })

  // Four readings, four distinct strings. Asserting a phrase is absent is not
  // enough on its own - a component that threw would satisfy all of those - so
  // this pins that the four are different renderings rather than four ways of
  // rendering nothing.
  it('renders four readings that are all different', () => {
    const readings = [text(clean), text(changes), text(incomplete), text(noAgents)]

    expect(new Set(readings).size).toBe(4)
    for (const reading of readings) expect(reading.length).toBeGreaterThan(40)
  })
})

// How a report reads at a glance, once it is known to be safe to render.
describe('reading a plan', () => {
  it('says in words that an agent could not be planned', () => {
    // Its changes are empty, so the card's summary was blank and the red error
    // text below it was the only signal - colour carrying the finding.
    const markup = text(
      report({
        no_baseline: 1,
        agents: [{ agent_id: 'web-02', unchanged: 0, changes: [], error: 'never converged' }],
      }),
    )

    expect(markup).toContain('web-02 could not plan')
    expect(markup).toContain('never converged')
  })

  it('totals the changes across the fleet, in the per-agent order', () => {
    const markup = text(
      report({
        changed: 2,
        agents: [
          {
            agent_id: 'web-01',
            unchanged: 3,
            changes: [
              { id: 'service.nginx', action: 'changed' },
              { id: 'package.curl', action: 'added' },
            ],
          },
          {
            agent_id: 'web-02',
            unchanged: 3,
            changes: [
              { id: 'package.curl', action: 'added' },
              { id: 'file./etc/motd', action: 'removed' },
            ],
          },
        ],
      }),
    )

    expect(markup).toContain('across the fleet: 2 added, 1 removed, 1 changed')
  })

  it('has no fleet total when nothing would change', () => {
    expect(text(report())).not.toContain('across the fleet')
  })
})
