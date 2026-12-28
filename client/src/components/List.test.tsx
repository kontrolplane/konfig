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
  ListBody,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  ROW_CONTROLS,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from './List'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'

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

// Every opening tag of one kind, so an assertion about an attribute does not
// also assert the order React happened to emit its attributes in - a spread
// prop lands after the literal ones, so `data-slot="x" aria-hidden` becoming
// `data-slot="x" class=… aria-hidden` is a refactor away in a file this one
// does not own.
const tags = (markup: string, name: string) => markup.match(new RegExp(`<${name}[^>]*>`, 'g')) ?? []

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

  // Reloading the tab was the only way to ask again, and it threw away the
  // filter and the page the operator was on.
  describe('retry', () => {
    it('is offered only when the page can retry', () => {
      expect(rows(<ListError colSpan={4} subject="reactors" />)).not.toContain('retry')
      const markup = rows(<ListError colSpan={4} subject="reactors" onRetry={() => {}} />)
      expect(text(markup)).toContain('retry')
      expect(markup).toContain('<button')
    })

    it('holds a disabled, busy state while the retry is in flight', () => {
      const markup = rows(<ListError colSpan={4} subject="reactors" onRetry={() => {}} retrying />)
      expect(markup).toMatch(/<button[^>]* disabled=""/)
      expect(markup).toContain('aria-busy="true"')
      expect(markup).toContain('animate-spin')
    })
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

    expect(body).toBe('no reactors match your search. clear the filter to see all of them.')
    expect(body).not.toContain('controlplane')
  })

  it('spans the table and wraps', () => {
    const markup = rows(<ListNoMatches colSpan={3} label="reactors" />)

    expect(markup).toContain('colSpan="3"')
    expect(markup).toContain('whitespace-normal')
  })
})

describe('ListLoading', () => {
  // The fourth state. It has to be visibly none of the other three: no sentence
  // at all, because there is nothing yet to say. The only text in the markup is
  // the sr-only announcement below, which is not on screen.
  it('renders placeholder rows and shows no copy', () => {
    const markup = rows(<ListLoading colSpan={4} />)

    expect(markup.split('data-slot="skeleton"').length - 1).toBe(3)
    expect(text(markup)).toBe('loading the list')
    expect(markup).toContain('class="sr-only"')
    // None of the other three states' wording, so a reader arriving mid-load is
    // never told something about the data that is not known yet.
    expect(text(markup)).not.toContain('controlplane')
    expect(text(markup)).not.toContain('match your search')
  })

  it('takes a row count so a page can match its usual density', () => {
    expect(
      rows(<ListLoading colSpan={4} rows={6} />).split('data-slot="skeleton"').length - 1,
    ).toBe(6)
  })

  it('spans the whole table so the placeholders do not sit in one column', () => {
    expect(rows(<ListLoading colSpan={7} rows={1} />)).toContain('colSpan="7"')
  })

  // What a screen reader was told before this existed: nothing, six times over.
  // Six bare skeletons in six rows announce as six blank rows of a table, which
  // reads as "this table has rows and every one of them is empty" - the empty
  // state, asserted with more confidence than the page has any basis for.
  describe('what a screen reader is told', () => {
    it('keeps every skeleton out of the accessibility tree', () => {
      const skeletons = tags(rows(<ListLoading colSpan={4} rows={4} />), 'div').filter((tag) =>
        tag.includes('data-slot="skeleton"'),
      )

      expect(skeletons.length).toBe(4)
      for (const tag of skeletons) expect(tag).toContain('aria-hidden="true"')
    })

    // The rows as well as the skeletons, or the table still announces its shape
    // as four rows of nothing. The first row is the exception because it is the
    // one carrying the announcement.
    it('hides every row past the one carrying the announcement', () => {
      const trs = tags(rows(<ListLoading colSpan={4} rows={4} />), 'tr')

      expect(trs.length).toBe(4)
      expect(trs[0]).not.toContain('aria-hidden')
      for (const tag of trs.slice(1)) expect(tag).toContain('aria-hidden="true"')
    })

    // One announcement for the whole surface, not one per placeholder: four
    // live regions all saying the same thing is the noise this replaced.
    it('announces once, not once per skeleton', () => {
      const markup = rows(<ListLoading colSpan={4} rows={6} />)

      expect(markup.split('role="status"').length - 1).toBe(1)
    })

    it('names what is on its way when the page knows the noun', () => {
      const markup = rows(<ListLoading colSpan={4} label="agents" />)

      expect(markup).toContain('<span role="status" class="sr-only">loading agents</span>')
      expect(text(markup)).toBe('loading agents')
    })

    // Fourteen call sites predate the prop and pass no label. The default has to
    // be something that is true of every list rather than a guess at its noun.
    it('falls back to wording that claims nothing about the data', () => {
      expect(text(rows(<ListLoading colSpan={4} />))).toBe('loading the list')
    })

    // The announcement lives inside the first placeholder row rather than in a
    // row of its own: an extra `tr` for sr-only text is a real row with a real
    // border, and a skeleton whose whole job is that nothing moves when the
    // data lands must not add one.
    it('adds no row of its own to carry the announcement', () => {
      expect(rows(<ListLoading colSpan={4} rows={3} />).split('<tr').length - 1).toBe(3)
      expect(rows(<ListLoading colSpan={4} rows={1} />).split('<tr').length - 1).toBe(1)
    })
  })
})

// The five states of section 1, as one primitive instead of four conditions
// re-typed above every list page's rows. The order of those conditions is the
// whole contract - an error that reaches the empty branch first renders the
// first-run panel and sends an operator to fix a config repo that is fine - so
// most of what is asserted here is which state wins when two could.
describe('ListBody', () => {
  const EMPTY = {
    icon: Server,
    title: 'no reactors yet',
    hint: 'declare one in konfig.hcl.',
  }

  // `state` is shaped so a TanStack query result satisfies it structurally;
  // spelled out here so each test says which flags it is about.
  function body(props: Partial<Parameters<typeof ListBody>[0]> = {}) {
    return renderToStaticMarkup(
      <Table>
        <ListBody
          state={{ isPending: false, isError: false }}
          rows={1}
          colSpan={4}
          subject="reactors"
          empty={EMPTY}
          {...props}
        >
          <TableRow>
            <TableCell>north-1</TableCell>
          </TableRow>
        </ListBody>
      </Table>,
    )
  }

  const pending = () => body({ state: { isPending: true, isError: false }, rows: 0 })
  const failed = () => body({ state: { isPending: false, isError: true }, rows: 0 })
  const empty = () => body({ rows: 0 })
  const noMatches = () => body({ rows: 0, filtered: true })
  const data = () => body()

  // A TanStack query result carries `refetch` and `isFetching`, so a page that
  // passes `state={query}` gets the retry with no wiring of its own.
  it('offers a retry on the error row when the state can refetch', () => {
    const markup = body({
      state: { isPending: false, isError: true, refetch: () => {}, isFetching: false },
      rows: 0,
    })
    expect(text(markup)).toContain('could not be loaded')
    expect(text(markup)).toContain('retry')
    expect(text(failed())).not.toContain('retry')
  })

  describe('each state renders, and renders only itself', () => {
    it('is a skeleton while the first read is in flight', () => {
      const markup = pending()

      expect(markup).toContain('data-slot="skeleton"')
      expect(text(markup)).toBe('loading reactors')
      expect(markup).not.toContain('north-1')
    })

    it('names the controlplane when the read failed', () => {
      const markup = failed()

      expect(text(markup)).toContain('reactors could not be loaded')
      expect(text(markup)).toContain('the request to the controlplane failed')
      expect(markup).not.toContain('data-slot="skeleton"')
      expect(markup).not.toContain('north-1')
    })

    it('offers the first-run panel for a list that is genuinely empty', () => {
      const markup = empty()

      expect(text(markup)).toContain('no reactors yet')
      expect(text(markup)).toContain('declare one in konfig.hcl.')
      expect(markup).not.toContain('controlplane')
    })

    it('blames the search when a filter excluded everything', () => {
      const markup = noMatches()

      expect(text(markup)).toBe(
        'no reactors match your search. clear the filter to see all of them.',
      )
      expect(markup).not.toContain('no reactors yet')
      expect(markup).not.toContain('controlplane')
    })

    it('renders the rows once there are some', () => {
      const markup = data()

      expect(markup).toContain('north-1')
      expect(markup).not.toContain('data-slot="skeleton"')
      expect(markup).not.toContain('controlplane')
      expect(markup).not.toContain('no reactors')
    })

    // Five readings, five markups. A component that threw would render as the
    // same empty string in every branch and satisfy every `not.toContain`
    // above, so the distinctness is asserted directly.
    it('gives five distinguishable answers', () => {
      const all = [pending(), failed(), empty(), noMatches(), data()]

      expect(new Set(all).size).toBe(5)
      for (const markup of all) expect(markup).not.toBe('')
    })
  })

  // The branch order, which is the reason this primitive exists at all.
  describe('which state wins when two conditions hold at once', () => {
    // The bug features/list-failure.test.tsx exists to catch: an unreachable
    // controlplane also leaves the page with no rows, so the empty branch is
    // reachable from the error state unless the error branch comes first.
    it('reports the failure rather than the first-run panel', () => {
      const markup = failed()

      expect(text(markup)).toContain('could not be loaded')
      expect(markup).not.toContain('no reactors yet')
      expect(markup).not.toContain('declare one in konfig.hcl.')
    })

    // And with a filter in the box as well, which is the same collapse one step
    // further along: a failed read must not read as a search that matched
    // nothing either.
    it('reports the failure rather than an empty search', () => {
      const markup = body({ state: { isPending: false, isError: true }, rows: 0, filtered: true })

      expect(text(markup)).toContain('could not be loaded')
      expect(markup).not.toContain('match your search')
    })

    // A first load that has already failed once is still a first load as far as
    // the page is concerned, and a skeleton is the honest reading while the
    // retry is in flight.
    it('stays a skeleton while a retry is pending', () => {
      const markup = body({ state: { isPending: true, isError: true }, rows: 0 })

      expect(markup).toContain('data-slot="skeleton"')
      expect(markup).not.toContain('could not be loaded')
    })

    // `filtered` is what separates the two zero-row readings, and getting it
    // backwards is how an operator is told their fleet is empty because they
    // typed into a search box.
    it('separates the two zero-row readings on the filter alone', () => {
      expect(empty()).not.toBe(noMatches())
      expect(text(empty())).toContain('no reactors yet')
      expect(text(noMatches())).toBe(
        'no reactors match your search. clear the filter to see all of them.',
      )
    })
  })

  // The container whose content is being swapped is the one that has to say so,
  // and it is the tbody - which is why this renders the tbody rather than a
  // fragment of rows the call site has to wrap itself.
  describe('aria-busy', () => {
    it('marks the swapping container busy while the read is in flight', () => {
      expect(pending()).toContain('data-slot="table-body"')
      expect(pending()).toContain('aria-busy="true"')
    })

    // Explicitly false rather than absent in the other four, so the attribute is
    // a reading of the state and not something that lingers from a previous one.
    it('says so explicitly once the read has landed', () => {
      for (const markup of [failed(), empty(), noMatches(), data()]) {
        expect(markup).toContain('aria-busy="false"')
        expect(markup).not.toContain('aria-busy="true"')
      }
    })
  })

  describe('the two nouns', () => {
    // `subject` is the error sentence's noun and `label` the search and loading
    // sentences'. They are the same word on every page but audit, whose error
    // reads "the audit log could not be loaded" while its rows are entries.
    const audit = (props: Partial<Parameters<typeof ListBody>[0]>) =>
      body({ subject: 'the audit log', label: 'entries', ...props })

    it('uses the subject for the failure', () => {
      expect(text(audit({ state: { isPending: false, isError: true }, rows: 0 }))).toContain(
        'the audit log could not be loaded',
      )
    })

    it('uses the label for the search and the announcement', () => {
      expect(text(audit({ rows: 0, filtered: true }))).toBe(
        'no entries match your search. clear the filter to see all of them.',
      )
      expect(text(audit({ state: { isPending: true, isError: false }, rows: 0 }))).toBe(
        'loading entries',
      )
    })

    // One noun is the common case, so the label follows the subject unless a
    // page says otherwise - otherwise fourteen pages type the same word twice.
    it('defaults the label to the subject', () => {
      expect(text(noMatches())).toBe(
        'no reactors match your search. clear the filter to see all of them.',
      )
      expect(text(pending())).toBe('loading reactors')
    })
  })

  it('threads the column span through every state, so no message sits in one column', () => {
    for (const markup of [pending(), failed(), empty(), noMatches()]) {
      expect(markup).toContain('colSpan="4"')
    }
  })

  it('takes a skeleton row count for a page whose rows are taller', () => {
    const markup = body({ state: { isPending: true, isError: false }, rows: 0, skeletonRows: 8 })

    expect(markup.split('data-slot="skeleton"').length - 1).toBe(8)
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
    // And exactly one stop, not one plus a chevron: tabbing a forty-row table
    // twice per row is the cost of making the trailing affordance focusable.
    expect(markup.split('<a').length - 1).toBe(1)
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

  // The column most likely to be clipped is the one an operator usually wants
  // to read whole, so a plain string's full text is a hover away.
  it('titles a plain-string cell with its full text', () => {
    expect(rows(<tr>{<RowFill>a very long description</RowFill>}</tr>)).toContain(
      'title="a very long description"',
    )
    expect(
      rows(
        <tr>
          <RowFill title="the whole path">
            <code>path</code>
          </RowFill>
        </tr>,
      ),
    ).toContain('title="the whole path"')
    expect(
      rows(
        <tr>
          <RowFill>
            <code>node</code>
          </RowFill>
        </tr>,
      ),
    ).not.toContain('title=')
  })

  it('threads a caller class into the truncating child', () => {
    expect(rows(<tr>{<RowFill className="font-mono">x</RowFill>}</tr>)).toContain('font-mono')
  })
})

// The row's click guard. There is no DOM in this run, so `closest` itself
// cannot be exercised - what is pinned here is the selector list, because the
// regression worth guarding is somebody trimming it back to the four selectors
// it started as.
//
// A row click that hijacks a control is not a cosmetic fault: the control has no
// other way to be used with a mouse, and the operator is navigated away from the
// page they were trying to act on.
describe('ROW_CONTROLS', () => {
  const selectors = ROW_CONTROLS.split(',')

  it('defers to every natively interactive element a cell can hold', () => {
    // `select` and `textarea` swallow their own clicks; `label` forwards a click
    // to the control it names; `summary` toggles its details. All four were
    // missing, and all four are a control the row would have taken over.
    expect(selectors).toEqual(
      expect.arrayContaining(['a', 'button', 'input', 'select', 'textarea', 'label', 'summary']),
    )
  })

  // Radix portals its menus, selects and dialogs to document.body, but React
  // events still bubble along the React tree - so a menu item or a dialog
  // rendered inside a RowLink reaches the row's handler from outside the row's
  // DOM subtree entirely. `[role="menuitem"]` was in the original list for
  // exactly this reason; the rest of the portalled set was not.
  it('defers to the portalled Radix roles that are not buttons', () => {
    expect(selectors).toEqual(
      expect.arrayContaining([
        '[role="menuitem"]',
        '[role="menuitemcheckbox"]',
        '[role="menuitemradio"]',
        // SelectItem is a div, so nothing above matched it: a click on an option
        // navigated the row behind the open select.
        '[role="option"]',
        // And the content panel of a dialog opened from a row, so reading a
        // confirmation's description does not navigate the row underneath it.
        '[role="dialog"]',
        '[role="alertdialog"]',
      ]),
    )
  })

  // These are `<button>` in radix-ui 1.6 and so already covered by `button`.
  // Listed anyway because `asChild` on a span is one prop away from silently
  // un-covering them.
  it('defers to the button-backed widget roles as well', () => {
    expect(selectors).toEqual(
      expect.arrayContaining([
        '[role="combobox"]',
        '[role="checkbox"]',
        '[role="switch"]',
        '[role="radio"]',
        '[role="tab"]',
      ]),
    )
  })

  it('is a comma-separated selector list with no blank entries', () => {
    expect(selectors.length).toBe(new Set(selectors).size)
    for (const selector of selectors) expect(selector.trim()).toBe(selector)
    for (const selector of selectors) expect(selector).not.toBe('')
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

  // The way back from "no matches" without selecting the query and deleting
  // it, and only while there is a query, so an empty bar has no dead tab stop.
  it('offers a named clear control only while there is a query', () => {
    const empty = renderToStaticMarkup(
      <ListSearch value="" onChange={() => {}} placeholder="search" />,
    )
    const typed = renderToStaticMarkup(
      <ListSearch value="north" onChange={() => {}} placeholder="search" />,
    )

    expect(empty).not.toContain('clear search')
    expect(typed).toContain('aria-label="clear search"')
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

    // The placeholder is a bare div, so the whole line - which is one link -
    // used to announce as "files" and nothing else: the same reading as a count
    // of nothing, on the page whose entire job is saying how much the git
    // source declares. The skeleton is hidden and the word is what is read.
    //
    // Not a role="status": the source page draws seven of these at once, and
    // seven live regions announcing in turn is the noise one-per-surface exists
    // to stop. As part of the link's accessible name it is read on arrival.
    it('says it is loading rather than announcing an absent count', async () => {
      const markup = await row({ loading: true })

      const skeleton = tags(markup, 'div').find((tag) => tag.includes('data-slot="skeleton"'))
      expect(skeleton).toContain('aria-hidden="true"')
      expect(markup).toContain('<span class="sr-only">loading</span>')
      expect(markup).not.toContain('role="status"')
      expect(text(markup)).toContain('loading')
    })

    it('says nothing of the sort once it has an answer', async () => {
      expect(text(await row({ count: 4 }))).not.toContain('loading')
      expect(text(await row({}))).not.toContain('loading')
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
