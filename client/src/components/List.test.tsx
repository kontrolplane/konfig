import { describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { FolderGit2, Server } from 'lucide-react'

import {
  CardEmptyState,
  EmptyState,
  InventoryRow,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  ListStates,
  ListTable,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from './List'
import { Table, TableBody } from '@/components/ui/table'

// The shared chrome every configuration list page renders. Most of what is
// asserted here is about telling four states apart - loading, empty, filtered to
// nothing, and failed - because collapsing any two of them sends an operator to
// the wrong place: their konfig.hcl instead of the controlplane, or the other
// way round.

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// Rows are table children and links need a router, so both harnesses are here.
// The table wrapper is not cosmetic: a `td` has to have a `tr` and a `table`
// above it or the markup being asserted is not the markup that ships.
function rows(children: ReactNode) {
  return renderToStaticMarkup(
    <Table>
      <TableBody>{children}</TableBody>
    </Table>,
  )
}

async function routed(node: ReactNode): Promise<string> {
  const rootRoute = createRootRoute({ component: () => node })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/files' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/files/$fileId' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  // A thrown render is swallowed by the router's boundary and becomes an empty
  // string, which would make every assertion below pass against nothing.
  expect(markup).not.toBe('')
  return markup
}

describe('EmptyState', () => {
  it('states what the list is and how something gets into it', () => {
    const body = text(
      renderToStaticMarkup(
        <EmptyState icon={Server} title="no reactors yet" hint="declare one in konfig.hcl." />,
      ),
    )

    expect(body).toContain('no reactors yet')
    expect(body).toContain('declare one in konfig.hcl.')
  })

  // `tone` is the whole reason a failed fetch can share this layout without
  // sharing its reading: the destructive circle is what stops an error being
  // mistaken for the thing it is the opposite of.
  describe('tone', () => {
    const state = (tone?: 'default' | 'error') =>
      renderToStaticMarkup(
        <EmptyState icon={Server} title="could not load" hint="the request failed." tone={tone} />,
      )

    it('gives an error the destructive treatment', () => {
      expect(state('error')).toContain('bg-destructive/10')
      expect(state('error')).toContain('text-destructive')
    })

    it('leaves the default state neutral, so it does not read as a failure', () => {
      expect(state()).not.toContain('destructive')
      expect(state()).toContain('bg-muted')
      expect(state('default')).not.toContain('destructive')
    })
  })

  // The icon is decoration on top of the title; announced, it is an unlabelled
  // graphic in front of the sentence that already says it.
  it('keeps its icon out of the accessibility tree', () => {
    expect(renderToStaticMarkup(<EmptyState icon={Server} title="t" hint="h" />)).toContain(
      'aria-hidden',
    )
  })

  it('accepts a node as the hint, so it can carry a link', () => {
    const markup = renderToStaticMarkup(
      <EmptyState
        icon={Server}
        title="t"
        hint={
          <>
            see <a href="/docs">the documentation</a>
          </>
        }
      />,
    )

    expect(markup).toContain('the documentation')
  })
})

// The same state for a section that is not a table. The card around it was
// written out five times, one of them already factored into a private local
// helper that is exactly this, and two more used a different padding for the
// same role - so the same state was two heights depending on which page an
// operator was standing on.
describe('CardEmptyState', () => {
  it('puts the state on a card of its own', () => {
    const markup = renderToStaticMarkup(
      <CardEmptyState icon={Server} title="no agents yet" hint="enrol one." />,
    )

    expect(markup).toContain('data-slot="card"')
    expect(text(markup)).toContain('no agents yet')
  })

  it('passes the tone through, so a failure still reads as one', () => {
    expect(
      renderToStaticMarkup(
        <CardEmptyState icon={Server} title="could not load" hint="h" tone="error" />,
      ),
    ).toContain('bg-destructive/10')
  })
})

// The state a failed fetch owns, and the reason it is not ListEmpty. Seven pages
// hand-rolled this row in four different wordings before it existed, and an
// empty list sends an operator to their konfig.hcl while an error sends them to
// the controlplane. These are the two assertions that keep them apart.
describe('ListError versus ListEmpty', () => {
  it('names the controlplane, so the operator looks in the right place', () => {
    const body = text(rows(<ListError colSpan={4} subject="reactors" />))

    expect(body).toContain('reactors')
    expect(body).toContain('controlplane')
    expect(body).toContain('could not be loaded')
  })

  // The failure mode this exists to stop: a controlplane that is down rendering
  // as "there is nothing here yet", which is a confident statement about the
  // operator's repo that the console has no basis for.
  it('never reads as "nothing here yet"', () => {
    const body = text(rows(<ListError colSpan={4} subject="reactors" />)).toLowerCase()

    expect(body).not.toContain('yet')
    expect(body).not.toContain('declare')
    expect(body).not.toContain('no reactors')
  })

  // And the converse: an empty list must not blame the controlplane for a repo
  // that genuinely declares nothing.
  it('is not what an empty list says', () => {
    const body = text(
      rows(
        <ListEmpty
          colSpan={4}
          icon={Server}
          title="no reactors yet"
          hint="declare one in konfig.hcl."
        />,
      ),
    )

    expect(body).toContain('no reactors yet')
    expect(body).not.toContain('controlplane')
    expect(body).not.toContain('failed')
  })

  // Two of the seven hand-rolled copies were missing `whitespace-normal`, so on
  // a narrow window the message was pinned to one line and forced the table to
  // scroll sideways to be read - the message about something having gone wrong
  // being the thing you had to fight to read.
  it('wraps rather than forcing the table to scroll sideways', () => {
    expect(rows(<ListError colSpan={4} subject="reactors" />)).toContain('whitespace-normal')
    expect(rows(<ListEmpty colSpan={4} icon={Server} title="t" hint="h" />)).toContain(
      'whitespace-normal',
    )
  })

  it('spans the whole table in both states', () => {
    expect(rows(<ListError colSpan={5} subject="files" />)).toContain('colSpan="5"')
    expect(rows(<ListEmpty colSpan={5} icon={Server} title="t" hint="h" />)).toContain(
      'colSpan="5"',
    )
  })

  // ListEmpty is a thin wrapper, and the tone has to survive the trip or an
  // error rendered through it silently loses its treatment.
  it('passes tone through to the state inside it', () => {
    expect(rows(<ListEmpty colSpan={4} icon={Server} title="t" hint="h" tone="error" />)).toContain(
      'bg-destructive/10',
    )
  })
})

// A third state again: the data arrived, there is some of it, and the operator's
// own filter is what excluded it. Telling them the list is empty here would send
// them looking for a problem that is a search box away.
describe('ListNoMatches', () => {
  it('blames the search rather than the data or the controlplane', () => {
    const body = text(rows(<ListNoMatches colSpan={3} label="reactors" />))

    expect(body).toBe('no reactors match your search.')
    expect(body).not.toContain('controlplane')
  })

  it('spans the table and wraps', () => {
    const markup = rows(<ListNoMatches colSpan={3} label="reactors" />)

    expect(markup).toContain('colSpan="3"')
    expect(markup).toContain('whitespace-normal')
  })
})

describe('ListLoading', () => {
  // The fourth state. It has to be visibly none of the other three: no words at
  // all, because there is nothing yet to say.
  it('renders placeholder rows and says nothing', () => {
    const markup = rows(<ListLoading colSpan={4} />)

    expect(text(markup)).toBe('')
    expect(markup.split('data-slot="skeleton"').length - 1).toBe(3)
  })

  it('takes a row count so a page can match its usual density', () => {
    expect(
      rows(<ListLoading colSpan={4} rows={6} />).split('data-slot="skeleton"').length - 1,
    ).toBe(6)
  })

  it('spans the whole table so the placeholders do not sit in one column', () => {
    expect(rows(<ListLoading colSpan={7} rows={1} />)).toContain('colSpan="7"')
  })

  // Given the column shape it stops being three full-width grey bars in front
  // of a six-column table: one cell per column, so the placeholder and the
  // loaded table have the same grid and the card does not jump when the fetch
  // lands.
  describe('when it knows the column shape', () => {
    const shaped = () =>
      rows(
        <ListLoading
          rows={1}
          columns={[{ label: 'name' }, { label: 'size', align: 'right' }, { width: 'w-10' }]}
        />,
      )

    it('emits one cell per column rather than one spanning cell', () => {
      const markup = shaped()

      expect(markup).not.toContain('colSpan')
      expect(markup.split('<td').length - 1).toBe(3)
      expect(markup.split('data-slot="skeleton"').length - 1).toBe(3)
    })

    it('sizes each placeholder like the column it stands in for', () => {
      const markup = shaped()

      // A number is short and sits against the right edge; an affordance column
      // is an icon; everything else fills its column.
      expect(markup).toContain('text-right')
      expect(markup).toContain('w-full')
      expect(markup).toContain('size-4')
    })

    it('still says nothing at all', () => {
      expect(text(shaped())).toBe('')
    })
  })
})

// The four states as one decision. Every page used to re-type the chain, and it
// had already diverged - one page guarded the error with `isError`, another with
// `!isLoading && isError`, a third ordered the branches differently - so what is
// asserted here is that exactly one state renders and which one wins.
describe('ListStates', () => {
  const states = (props: Partial<Parameters<typeof ListStates>[0]> = {}) =>
    rows(
      <ListStates
        colSpan={4}
        isLoading={false}
        isError={false}
        subject="reactors"
        shown={0}
        empty={{ icon: Server, title: 'no reactors yet', hint: 'declare one in konfig.hcl.' }}
        {...props}
      />,
    )

  it('shows placeholders while the list loads, and nothing else', () => {
    const markup = states({ isLoading: true })

    expect(text(markup)).toBe('')
    expect(markup).toContain('data-slot="skeleton"')
  })

  // Loading first, because a query that is refetching after a failure is both
  // loading and errored, and the two pages that guarded on `isError` alone
  // flashed the failure card over a fetch that was still in flight.
  it('prefers loading over a stale failure', () => {
    expect(text(states({ isLoading: true, isError: true }))).toBe('')
  })

  // The contract the whole file exists for: a failed fetch is not an empty
  // repo. "no reactors yet" on an unreachable controlplane sends an operator to
  // fix a konfig.hcl that is fine.
  it('blames the controlplane rather than the repo when the fetch failed', () => {
    const body = text(states({ isError: true }))

    expect(body).toContain('controlplane')
    expect(body).not.toContain('no reactors yet')
  })

  it('renders nothing at all once there are rows to show', () => {
    const markup = states({ shown: 12, total: 40 })

    // No row of its own, not an invisible one: the caller's rows are the only
    // thing in the body.
    expect(markup).not.toContain('<td')
    expect(text(markup)).toBe('')
  })

  // The data arrived and the operator's own filter is what excluded it: telling
  // them the list is empty sends them looking for a problem that is a search box
  // away.
  it('blames the search when the rows exist but none are shown', () => {
    expect(text(states({ total: 40 }))).toBe('no reactors match your search.')
  })

  it('says what puts rows here when there genuinely are none', () => {
    const body = text(states({ total: 0 }))

    expect(body).toContain('no reactors yet')
    expect(body).not.toContain('search')
  })

  // A list the controlplane filtered for us cannot count what it did not
  // return, so the audit log says whether a filter is on instead of how many
  // rows there are behind it.
  it('takes `filtered` for a list filtered server-side', () => {
    expect(text(states({ filtered: true }))).toBe('no reactors match your search.')
    expect(text(states({ filtered: false }))).toContain('no reactors yet')
  })

  it('spans whatever the table is wide', () => {
    expect(states({ isError: true, colSpan: 6 })).toContain('colSpan="6"')
  })
})

// The span and the header come from one array, which is the point: every page
// used to keep a COLUMNS constant beside its table that had to equal the number
// of TableHeads above it, and the files page computed it as `canDelete ? 6 : 5`.
describe('ListTable', () => {
  const table = () =>
    renderToStaticMarkup(
      <ListTable
        columns={[{ label: 'name' }, { label: 'size', align: 'right' }, { width: 'w-10' }]}
      >
        <ListStates
          isLoading={false}
          isError
          subject="artifacts"
          shown={0}
          empty={{ icon: Server, title: 't', hint: 'h' }}
        />
      </ListTable>,
    )

  it('builds the header from the columns', () => {
    const markup = table()

    expect(markup).toContain('<th')
    expect(text(markup)).toContain('name')
    expect(text(markup)).toContain('size')
    expect(markup).toContain('text-right')
    expect(markup).toContain('w-10')
  })

  // A column that carries an affordance rather than data - the trailing
  // chevron, a delete button - has no name to announce, so it stays out of the
  // row's spoken columns instead of contributing a blank one.
  it('hides an unnamed affordance column from assistive technology', () => {
    expect(table()).toMatch(/<th[^>]*aria-hidden/)
  })

  // The whole reason the columns are a list rather than markup: the state rows
  // inside the body get their span from the same array, so the header and the
  // span cannot disagree.
  it('hands the column count to the state rows inside it', () => {
    expect(table()).toContain('colSpan="3"')
  })
})

describe('row parts', () => {
  // The keyboard and screen-reader path through a list is the name cell's
  // anchor. The row click is a mouse convenience on top of it, and the reason it
  // is not itself a link or a button is that it would be a second tab stop
  // leading to the same place.
  it('puts the real link in the name cell, not on the row', async () => {
    const markup = await routed(
      <Table>
        <TableBody>
          <RowLink to="/files">
            <RowName to="/files">konfig.hcl</RowName>
            <RowChevron />
          </RowLink>
        </TableBody>
      </Table>,
    )

    expect(markup).toContain('<a')
    expect(markup).toContain('konfig.hcl')
    expect(markup).toMatch(/<td[^>]*>\s*<a[^>]*>konfig\.hcl<\/a>\s*<\/td>/)
    // The row itself is a plain tr: no role, no tabindex, nothing that would
    // make it a second stop.
    expect(markup).not.toMatch(/<tr[^>]*tabindex/)
    expect(markup).not.toMatch(/<tr[^>]*role="link"/)
  })

  it('marks the row as clickable and groups it for the chevron', async () => {
    const markup = await routed(
      <Table>
        <TableBody>
          <RowLink to="/files">
            <RowName to="/files">konfig.hcl</RowName>
          </RowLink>
        </TableBody>
      </Table>,
    )

    expect(markup).toMatch(/<tr[^>]*class="[^"]*cursor-pointer/)
    expect(markup).toMatch(/<tr[^>]*class="[^"]*group/)
  })

  // Decoration: the chevron repeats what the row's link already says, so
  // announcing it adds a stray "chevron right" to every row in the table.
  it('keeps the trailing chevron out of the accessibility tree', () => {
    expect(rows(<tr>{<RowChevron />}</tr>)).toContain('aria-hidden')
  })

  // One per table, on the most descriptive column. `w-full max-w-0` is the
  // idiom that makes a cell absorb the spare width and then truncate inside it,
  // rather than stretching the row until the table scrolls.
  it('absorbs the spare width and truncates instead of stretching the row', () => {
    const markup = rows(<tr>{<RowFill>a very long description</RowFill>}</tr>)

    expect(markup).toContain('max-w-0')
    expect(markup).toContain('truncate')
  })

  it('threads a caller class into the truncating child', () => {
    expect(rows(<tr>{<RowFill className="font-mono">x</RowFill>}</tr>)).toContain('font-mono')
  })

  // The cell's whole job is to cut text off, and the tooltip is the only way to
  // read the rest. As an opt-in it was remembered on four truncating columns and
  // forgotten on the fifth, so it belongs on the component.
  it('carries the tooltip that reveals what it truncated', () => {
    expect(rows(<tr>{<RowFill title="a very long description">x</RowFill>}</tr>)).toContain(
      'title="a very long description"',
    )
  })
})

describe('ListSearch', () => {
  // The input is the only control in the bar and its placeholder is its whole
  // description, so it is also the label - otherwise the filter is an unnamed
  // text box.
  it('labels the filter with its own placeholder', () => {
    const markup = renderToStaticMarkup(
      <ListSearch value="" onChange={() => {}} placeholder="search reactors" />,
    )

    expect(markup).toContain('aria-label="search reactors"')
    expect(markup).toContain('placeholder="search reactors"')
  })

  it('renders extra controls beside the box', () => {
    const markup = renderToStaticMarkup(
      <ListSearch value="" onChange={() => {}} placeholder="search">
        <button>filter</button>
      </ListSearch>,
    )

    expect(markup).toContain('filter')
  })
})

describe('InventoryRow', () => {
  const row = (props: Partial<Parameters<typeof InventoryRow>[0]> = {}) =>
    routed(<InventoryRow to="/files" label="files" icon={FolderGit2} {...props} />)

  it('links the label and its count through to the list', async () => {
    const markup = await row({ count: 12 })

    expect(markup).toContain('<a')
    expect(text(markup)).toContain('files')
    expect(text(markup)).toContain('12')
  })

  // Zero is a real answer - the repo declares none - and has to render as the
  // number rather than falling through to the "we do not know" dash.
  it('renders a genuine zero as a zero', async () => {
    expect(text(await row({ count: 0 }))).toContain('0')
    expect(await row({ count: 0 })).not.toContain('—')
  })

  // Without the loading flag a controlplane that is down renders the same em
  // dash as one that is mid-fetch, and the source page's inventory reads as
  // "nothing is declared" rather than "we could not ask".
  describe('the three answers it can give', () => {
    it('shows a placeholder while the count is on its way', async () => {
      const markup = await row({ loading: true })

      expect(markup).toContain('data-slot="skeleton"')
      expect(markup).not.toContain('—')
    })

    it('shows a dash when the count is genuinely unknown', async () => {
      const markup = await row({})

      expect(markup).toContain('—')
      expect(markup).not.toContain('data-slot="skeleton"')
    })

    it('shows the number once it has one', async () => {
      const markup = await row({ count: 3, loading: false })

      expect(text(markup)).toContain('3')
      expect(markup).not.toContain('data-slot="skeleton"')
    })
  })
})
