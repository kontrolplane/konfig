import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './table'

const table = (props: Parameters<typeof Table>[0]) =>
  renderToStaticMarkup(
    <Table {...props}>
      <TableHeader>
        <TableRow>
          <TableHead>name</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>web-01</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  )

// A long table pins its header inside a scroll region of its own. That region
// has to be reachable from the keyboard and named, or its rows below the fold
// are unreadable without a mouse; and a table that did not ask for it must stay
// exactly the plain horizontally-scrolling container every other page relies on.
describe('Table', () => {
  it('makes a sticky-header table a named, focusable scroll region', () => {
    const markup = table({ stickyHeader: true, regionLabel: 'event stream' })
    expect(markup).toContain('role="region"')
    expect(markup).toContain('tabindex="0"')
    expect(markup).toContain('aria-label="event stream"')
    expect(markup).toContain('[&amp;_thead]:sticky')
    expect(markup).toContain('overflow-y-auto')
  })

  it('leaves an ordinary table as a plain container with no tab stop', () => {
    const markup = table({})
    expect(markup).not.toContain('role="region"')
    expect(markup).not.toContain('tabindex')
    expect(markup).not.toContain('sticky')
    expect(markup).toContain('overflow-x-auto')
  })
})
