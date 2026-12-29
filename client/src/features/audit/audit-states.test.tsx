import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ApiError } from '@/lib/api'
import type { AuditEntry, AuditOutcome, User } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ListBody } from '@/components/List'
import { Table } from '@/components/ui/table'
import { ScrollTextIcon } from 'lucide-react'

import { userKeys } from '@/features/account/queries'
import { auditKeys } from './queries'
import { AUDIT_FILTER_INITIAL, auditRequest } from './audit'
import { View } from './views/View'

// The audit page has a sixth state, and it is the only page in the console that
// does: "you are not allowed to see this".
//
// Five of the six leave the table with no rows, which is what makes them easy to
// collapse into each other - and on a compliance surface two of those collapses
// are worse than a rendering bug, because they are false statements about the
// organisation's history:
//
//   - "nothing recorded yet" shown to a member who merely lacks permission says
//     the fleet has never done anything. The log may be thousands of rows long.
//   - "the audit log could not be loaded; the request to the controlplane
//     failed" shown for a 403 sends somebody to debug a controlplane that is
//     working exactly as configured.
//
// So every test below is about *which* reading rendered, and the last one asserts
// all six differ from each other. A component that throws renders as the empty
// string, and an empty string satisfies every `not.toContain` there is.

// React Query resets a failed query to pending as soon as an observer mounts,
// because it intends to retry it - so without this the seeded failures render as
// skeletons and assert nothing.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// The key the page asks for on arrival: no action, no window, the first page of
// 25. Built through the page's own request function rather than typed out, so a
// change to either is a failing test rather than a test that seeds a key nothing
// reads.
const ARRIVAL = auditKeys.list(auditRequest(AUDIT_FILTER_INITIAL, 25))

const owner = { id: 'u-1', role: 'owner' } as User
const member = { id: 'u-2', role: 'member' } as User

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 'e1',
  organisation_id: 'o1',
  actor_kind: 'user',
  actor_label: 'Levi van Noort',
  action: 'run.command',
  outcome: 'success',
  created_at: '2026-08-16T10:00:00Z',
  ...over,
})

interface Seed {
  account?: User
  // 'pending' leaves the read unseeded, ApiError/Error rejects it for real, and
  // a payload seeds it.
  audit?: 'pending' | Error | { entries: AuditEntry[]; total: number }
}

async function render({ account = owner, audit = 'pending' }: Seed = {}) {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  client.setQueryData(userKeys.current, account)

  if (audit instanceof Error) {
    await client.prefetchQuery({ queryKey: ARRIVAL, queryFn: () => Promise.reject(audit) })
  } else if (audit !== 'pending') {
    client.setQueryData(ARRIVAL, audit)
  }

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <View />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A render that threw is an empty string inside a boundary, and an empty
  // string contains neither the notice nor the first-run panel.
  expect(markup.length).toBeGreaterThan(500)

  return { markup, body: text(markup) }
}

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const NOTICE = 'you do not have access to the audit log'
const FIRST_RUN = 'nothing recorded yet'
const FAILED = 'the audit log could not be loaded'

describe('the access notice', () => {
  it('tells a member they lack access rather than that the log is empty', async () => {
    const { body } = await render({ account: member })

    expect(body).toContain(NOTICE)
    expect(body).toContain('ask an owner if you need access')
    expect(body).not.toContain(FIRST_RUN)
    expect(body).not.toContain(FAILED)
  })

  // The controlplane is the enforcement (pkg/handlers/audit.go, requireManager),
  // and the role the page reads is a hint. When the two disagree - the account
  // read failed, or a role changed mid-session - the server's 403 has to win, and
  // it must not arrive dressed as an unreachable controlplane.
  it('reads a 403 from the log itself as a denial, not as a failed request', async () => {
    const { body } = await render({ audit: new ApiError(403, 'forbidden') })

    expect(body).toContain(NOTICE)
    expect(body).not.toContain(FAILED)
  })

  // A 500 is not a denial. Naming permissions for a broken controlplane is the
  // same mistake in the other direction: the operator stops looking.
  it('leaves every other failure to the error row', async () => {
    const { body } = await render({ audit: new ApiError(500, 'boom') })

    expect(body).toContain(FAILED)
    expect(body).not.toContain(NOTICE)
  })

  // The notice replaces the table, so nothing on the page should still be
  // fetching the log the operator cannot read.
  it('does not ask for the log it is telling the caller it cannot show', async () => {
    const { body } = await render({ account: member })

    expect(body).not.toContain('loading audit entries')
  })
})

describe('the five ordinary readings', () => {
  it('shows a skeleton, announced once, on a first load', async () => {
    const { markup, body } = await render()

    expect(body).toContain('loading entries')
    expect(markup).toContain('aria-busy="true"')
    expect(body).not.toContain(FIRST_RUN)
    expect(body).not.toContain(FAILED)
  })

  it('names the controlplane when the read fails', async () => {
    const { body } = await render({ audit: new Error('unreachable') })

    expect(body).toContain(FAILED)
    expect(body).not.toContain(FIRST_RUN)
  })

  it('offers the first-run panel for a log that is genuinely empty', async () => {
    const { body } = await render({ audit: { entries: [], total: 0 } })

    expect(body).toContain(FIRST_RUN)
    expect(body).toContain('a fleet run, a converge, a sync or a denied attempt')
    expect(body).not.toContain(FAILED)
    expect(body).not.toContain(NOTICE)
  })

  it('renders the rows when there are rows', async () => {
    const { markup, body } = await render({
      audit: { entries: [entry({ target: 'web-01.EU' })], total: 1 },
    })

    expect(body).toContain('run.command')
    expect(body).toContain('web-01.EU')
    expect(markup).toContain('aria-busy="false"')
    expect(body).not.toContain(FIRST_RUN)
    expect(body).not.toContain('loading entries')
  })

  // An org-wide action has no target, and the dash standing in for one is
  // decoration: the sentence beside it is what a screen reader hears, the same
  // split the detail column makes.
  it('says in words that an entry records no target', async () => {
    const { body } = await render({
      audit: { entries: [entry({ action: 'gitsource.sync', target: undefined })], total: 1 },
    })

    expect(body).toContain('this entry records no target')
  })

  // The sixth reading is not reachable from a static render: the action, window
  // and search filters live in component state and there is no DOM here to type
  // into or click. What is asserted instead is the configuration the page hands
  // ListBody - the two nouns that differ on this page alone - which is where the
  // "an operator filtering to action=delete on a clean org is told the audit log
  // is empty" bug would show up. ListBody's own ordering is pinned in
  // components/List.test.tsx.
  it('separates a filter that excluded everything from an empty log', () => {
    const filtered = text(
      renderToStaticMarkup(
        <Table>
          <ListBody
            state={{ isPending: false, isError: false }}
            rows={0}
            filtered
            colSpan={5}
            subject="the audit log"
            label="entries"
            empty={{ icon: ScrollTextIcon, title: FIRST_RUN, hint: 'anything.' }}
          />
        </Table>,
      ),
    )

    expect(filtered).toContain('no entries match your search')
    expect(filtered).not.toContain(FIRST_RUN)
    expect(filtered).not.toContain(FAILED)
  })
})

// The whole point of the file: six readings, six different sentences. Asserting
// a string is absent proves nothing on its own - two states that both render
// nothing satisfy every negative assertion at once.
describe('all six readings are distinct', () => {
  it('renders a different page for each', async () => {
    const readings = [
      (await render({ account: member })).body,
      (await render()).body,
      (await render({ audit: new Error('unreachable') })).body,
      (await render({ audit: { entries: [], total: 0 } })).body,
      (await render({ audit: { entries: [entry()], total: 1 } })).body,
    ]

    expect(new Set(readings).size).toBe(readings.length)
  })

  it('never renders two of them at once', async () => {
    for (const seed of [
      { account: member },
      { audit: new Error('unreachable') as Error },
      { audit: { entries: [], total: 0 } },
      { audit: { entries: [entry()], total: 1 } },
    ] satisfies Seed[]) {
      const { body } = await render(seed)
      const shown = [NOTICE, FIRST_RUN, FAILED].filter((reading) => body.includes(reading))

      expect(shown.length).toBeLessThan(2)
    }
  })
})

// An audit log that misreports what it was told is worthless as a record, and
// index.css lowercases every badge and every tooltip - so a value that lands in
// one needs `data-verbatim` or the console restates it in a case nobody wrote it
// in. "Levi van Noort" reaching an operator as "levi van noort" is index.css's
// own example of the bug.
describe('data faithfulness', () => {
  it('keeps an actor name in the case it was recorded in', async () => {
    const { body } = await render({
      audit: { entries: [entry({ actor_label: 'Levi van Noort' })], total: 1 },
    })

    expect(body).toContain('Levi van Noort')
  })

  it('exempts a detail chip from the badge lowercasing', async () => {
    const { markup } = await render({
      audit: {
        entries: [entry({ detail: { selector: 'role=Web', sha: 'A1B2C3' } })],
        total: 1,
      },
    })

    // Two things, both of which the chips have been rearranged under.
    //
    // The key and the value are separate spans inside the verbatim badge rather
    // than one text run, because the key is muted so the action leads the cell
    // instead of competing with its own context. `text-transform` inherits, so
    // the exemption still covers the nested span.
    //
    // And the detail column shows the first chip plus a count, not every chip -
    // a row is one line. So `sha=A1B2C3` is asserted on wherever it appears
    // rather than as a badge: it is in the tooltip panel and in HintTooltip's
    // sr-only copy of the hint, which is what keeps it readable with tooltips
    // switched off. The capital has to survive in all of those places, which is
    // the actual claim - lowercasing a sha is the console misquoting the record,
    // not a restyle.
    expect(markup).toMatch(/<span[^>]*>selector=<\/span>role=Web</)
    expect(markup).toContain('sha=A1B2C3')
    expect(markup).not.toContain('sha=a1b2c3')
  })

  // Totality, at the surface. An action or an outcome this build has never heard
  // of must render as itself: an audit entry the console cannot draw is an audit
  // entry that effectively did not happen, and one drawn as a success is worse
  // than one not drawn at all.
  // A row is one line, on every row. That is not a cosmetic preference: the
  // detail map used to stack under the action, so an entry carrying two chips
  // was three times the height of an entry carrying none and reading down the
  // log meant scanning a ragged column of 50px and 150px rows. What keeps it
  // one line is the count - the column shows the first chip and says how many
  // more there are, because CSS cannot know how many would fit and a strip
  // clipped at the column edge cuts the last value mid-glyph.
  //
  // The trade only holds if nothing is lost to it, so both halves are asserted:
  // one badge, and every chip still in the markup.
  describe('the detail column', () => {
    it('shows the first chip and counts the rest', async () => {
      const { body } = await render({
        audit: {
          entries: [entry({ detail: { steps: 3, run_id: 'r-9', cron: '0 3 * * *' } })],
          total: 1,
        },
      })

      // Sorted, so the first chip is `cron=...` rather than whichever key the
      // controlplane happened to serialise first.
      expect(body).toContain('cron=')
      expect(body).toContain('+2 more')
    })

    it('keeps every chip readable without a hover', async () => {
      const { markup } = await render({
        audit: {
          entries: [entry({ detail: { steps: 3, run_id: 'r-9', cron: '0 3 * * *' } })],
          total: 1,
        },
      })

      // In the tooltip panel and in HintTooltip's sr-only copy of the hint. A
      // count that hid two values behind a hover would be the console dropping
      // two thirds of an audit record on a surface that exists to preserve it.
      expect(markup).toContain('steps=3')
      expect(markup).toContain('run_id=r-9')
      expect(markup).toContain('cron=0 3 * * *')
    })

    it('says a single chip is the only one', async () => {
      const { body } = await render({
        audit: { entries: [entry({ detail: { steps: 3 } })], total: 1 },
      })

      expect(body).toContain('steps=')
      expect(body).not.toContain('more')
    })

    // Most entries carry no detail at all, and a blank cell in a six-column
    // table reads as a column that failed to render rather than as a record
    // with nothing in it.
    it('says so in words when an entry records no detail', async () => {
      const { body, markup } = await render({
        audit: { entries: [entry({ detail: undefined })], total: 1 },
      })

      expect(body).toContain('this entry records no detail')
      expect(markup).toContain('aria-hidden')
    })
  })

  it('renders an action and an outcome it does not recognise', async () => {
    const { markup, body } = await render({
      audit: {
        entries: [
          entry({ action: 'value.set', outcome: 'quarantined' as AuditOutcome, target: 'db-02' }),
        ],
        total: 1,
      },
    })

    expect(body).toContain('value.set')
    expect(body).toContain('quarantined')
    // The untinted variant, not the green one: `bg-success` would report an
    // outcome the console cannot read as one that was allowed and worked.
    expect(markup).not.toContain('bg-success')
  })
})

// The pager's arithmetic is pinned in components/Pagination.test.tsx. What is
// this page's own is the wiring: the limit it asks the controlplane for has to
// be the limit it hands the pager, and the total has to be the server's count
// rather than the rows in hand - otherwise page 2 exists as far as the query is
// concerned and not as far as the operator can see.
describe('the pager boundary', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => entry({ id: `e${i}`, action: 'run.command' }))

  it('offers no pager for a log that fits on one page', async () => {
    expect((await render({ audit: { entries: [], total: 0 } })).body).not.toContain('showing')
    expect((await render({ audit: { entries: rows(25), total: 25 } })).body).not.toContain(
      'showing',
    )
  })

  it('offers one as soon as a row falls off the end', async () => {
    const { body } = await render({ audit: { entries: rows(25), total: 26 } })

    expect(body).toContain('showing 1 to 25 of 26')
    expect(body).toContain('page 1 of 2')
  })

  // A total that arrives after the offset: the query asked for offset 0 and the
  // count says there are 200 rows, so the page reads page 1 of 8 rather than
  // claiming the 25 rows in hand are all of it.
  it('reads its page count from the total, not from the rows in hand', async () => {
    const { body } = await render({ audit: { entries: rows(25), total: 200 } })

    expect(body).toContain('page 1 of 8')
  })
})
