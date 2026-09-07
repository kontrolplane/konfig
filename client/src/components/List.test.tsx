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
  EmptyState,
  InventoryRow,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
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
