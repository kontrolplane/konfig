import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { StateReport } from './StateReport'

// The report is what an operator reads after a converge or a dry run, and it is
// the only account of what happened on the machine. Five call sites render it
// (the agent tasks tab, the jobs detail, the events feed, the agent dry run, the
// profile dry run), so a misreading here is a misreading everywhere.
//
// No jsdom and no @testing-library: markup out of renderToStaticMarkup, read as
// a tag-stripped string.

const body = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const render = (text: string, props: { headline?: string } = {}) => {
  const markup = renderToStaticMarkup(<StateReport text={text} {...props} />)
  // A component that throws renders as '' and would satisfy every
  // not.toContain below without having drawn a report.
  expect(markup.length).toBeGreaterThan(80)
  return { markup, text: body(markup) }
}

// pkg/types/resource.go is explicit, and the two halves of it are the whole
// point of this block: `skipped` is reserved for a resource blocked by a failed
// requisite, and a satisfied guard (creates / unless / only_if) is an unchanged
// no-op that the agent reports as `unchanged (<guard>)`.
describe('the difference between a guard and a blocked requisite', () => {
  it('reads a satisfied guard as managed, with the guard as the reason', () => {
    const { text } = render(
      [
        'summary: 0 changed, 0 failed, 0 skipped, 1 unchanged',
        'cmd.migrate: unchanged (creates exists)',
      ].join('\n'),
    )

    // Asserted on the row rather than on the page, because the agent's own
    // summary line is rendered verbatim and does carry the word "skipped" -
    // re-wording a sentence the agent handed us is not this component's job.
    // The row is where an operator reads a verdict, and it is the row that must
    // not say either of the wrong things.
    expect(text).toContain('cmd.migrate managed')
    expect(text).toContain('creates exists')
    // Not a skip. A satisfied guard is the resource working exactly as
    // declared, and calling it a skip would make the four-way count lie.
    expect(text).not.toContain('cmd.migrate not run')
    expect(text).not.toContain('cmd.migrate skipped')
  })

  it('reads a blocked requisite as not run, naming what blocked it', () => {
    const { text } = render(
      [
        'summary: 0 changed, 1 failed, 1 skipped, 0 unchanged',
        'package.nginx: failed (exit status 100)',
        'service.nginx: skipped (requisite package.nginx failed)',
      ].join('\n'),
    )

    expect(text).toContain('service.nginx not run')
    expect(text).toContain('requisite package.nginx failed')
    // "skipped" reads as a decision somebody took. What it means is that the
    // resource never ran and the host holds whatever it held before.
    expect(text).not.toContain('service.nginx skipped')
    // And the resource that actually failed still says so, so the two rows are
    // not one reading.
    expect(text).toContain('package.nginx failed')
  })

  // The counts and the rows are two views of one run, so a run with resources
  // that never ran must not read as the quiet steady state in its header while
  // the rows below say otherwise.
  it('does not call a run with resources that never ran unchanged', () => {
    const { text } = render(
      [
        'summary: 0 changed, 1 failed, 3 skipped, 8 unchanged',
        'package.nginx: failed (exit status 100)',
      ].join('\n'),
    )

    expect(text).toContain('3 skipped')
    expect(text).not.toContain('8 managed')
  })

  it('does call a genuinely quiet run unchanged, and keeps the full line', () => {
    const { text } = render('summary: 0 changed, 0 failed, 0 skipped, 12 unchanged')

    expect(text).toContain('12 managed')
    // The shortened reading is a visual economy, not a loss: the agent's own
    // line is still there for anyone a mouse hover cannot reach.
    expect(text).toContain('0 changed, 0 failed, 0 skipped, 12 unchanged')
  })
})

// An agent running a newer build reports verdicts this console has never heard
// of. Falling through to a known one would report a fleet healthy on the
// strength of a word we failed to read.
describe('a verdict this console has never heard of', () => {
  it('shows the agent word rather than one we invented', () => {
    const { text } = render('file.motd: quarantined (policy hold)')

    expect(text).toContain('quarantined')
    expect(text).not.toContain('managed')
    expect(text).not.toContain('applied')
    expect(text).not.toContain('failed')
  })

  // index.css lowercases every [data-slot='badge'] as chrome. That is right for
  // the words we wrote and wrong for one the agent sent, so the badge carries
  // data-verbatim - an agent reporting `HeldByPolicy` must not be served back
  // as `heldbypolicy`, which is not a verdict anything emits.
  it('is not restyled into a word the agent never sent', () => {
    const { markup } = render('file.motd: HeldByPolicy')

    expect(markup).toMatch(/data-verbatim="true"[^>]*>HeldByPolicy</)
  })
})

// internal/agent/exec.go builds a command failure's error from a 256KB bounded
// buffer of the command's combined output, and renderReport wraps the whole
// thing in `failed (...)`. So a multi-line reason is the normal case for the one
// resource kind most likely to fail.
describe('a failure whose reason is several lines of output', () => {
  const REPORT = [
    'summary: 0 changed, 1 failed, 0 skipped, 1 unchanged',
    'cmd.install: failed (apt-get install: exit status 100: E: Unable to locate package foo',
    'E: Unable to locate package bar',
    'E: Broken packages)',
    'beacons: 2 configured',
  ].join('\n')

  it('keeps the whole reason on the resource that failed', () => {
    const { text } = render(REPORT)

    expect(text).toContain('E: Unable to locate package foo')
    expect(text).toContain('E: Unable to locate package bar')
    expect(text).toContain('E: Broken packages')
  })

  // The regression. The continuation lines fell through to the note branch, so
  // the stderr rendered as free-floating grey lines naming no resource, under a
  // first line cut one character short (slicing to a lastIndexOf(')') of -1).
  it('does not cut the first line or orphan the rest', () => {
    const { text } = render(REPORT)

    expect(text).toContain('E: Unable to locate package foo')
    expect(text).not.toContain('E: Unable to locate package fo ')
    // One row per resource plus the beacons note: the three stderr lines are
    // not three more rows.
    expect(text.match(/failed/g) ?? []).toHaveLength(2)
  })

  it('still closes the reason in time to read the note that follows', () => {
    const { text } = render(REPORT)
    expect(text).toContain('beacons: 2 configured')
  })

  // Paren depth is what separates a continuation from a note, and this is the
  // case a "swallow anything after a resource line" rule gets wrong.
  it('leaves a note alone when the reason closed on its own line', () => {
    const { text } = render(
      ['cmd.install: failed (exit status 1)', 'beacons: 2 configured'].join('\n'),
    )

    expect(text).toContain('exit status 1')
    expect(text).toContain('beacons: 2 configured')
  })
})

describe('the diff for a changed file', () => {
  const DIFF = [
    'summary: 1 changed, 0 failed, 0 skipped, 0 unchanged',
    'file.motd: would change',
    '@@ -1,2 +1,2 @@',
    '-old line',
    '+new line',
    ' context',
  ].join('\n')

  it('is attached to the resource above it and scrolls in its own box', () => {
    const { markup, text } = render(DIFF)

    expect(text).toContain('would change')
    expect(text).toContain('-old line')
    expect(text).toContain('+new line')
    // §6: the diff, not the report or the page, owns the horizontal scroll -
    // one long rendered template line must not scroll the dialog sideways.
    expect(markup).toContain('overflow-x-auto')
  })

  // §2: a real disclosure, named for the resource it belongs to, and wired to
  // the panel it controls. Twenty resources give the keyboard twenty of these.
  it('is a real button with aria-expanded and aria-controls', () => {
    const { markup } = render(DIFF)

    expect(markup).toMatch(/<button[^>]+aria-expanded="true"/)
    expect(markup).toMatch(/aria-controls="[^"]+"/)
    expect(markup).toContain('diff for file.motd')
    // The one outset focus treatment the console has; a hand-written ring is a
    // different ring weight halfway down a tabbed page.
    expect(markup).toContain('focus-ring')
  })
})

describe('a report with no per-resource lines', () => {
  it('says so rather than rendering an empty box', () => {
    const { text } = render('no-op: desired state unchanged since last converge (fast path)')
    expect(text).toContain('no-op')
  })

  it('says so for a report that is genuinely empty', () => {
    const { text } = render('')
    expect(text).toContain('no per-resource lines in this report')
  })
})

describe("the run's own failure", () => {
  it('is headlined above the counts rather than said twice', () => {
    const { text } = render(
      ['summary: 0 changed, 1 failed, 0 skipped, 0 unchanged', 'cmd.x: failed (boom)'].join('\n'),
      { headline: '1 of 34 resource(s) failed' },
    )

    expect(text).toContain('1 of 34 resource(s) failed')
    expect(text).toContain('boom')
  })
})
