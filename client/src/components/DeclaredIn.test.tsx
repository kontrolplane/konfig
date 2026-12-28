import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { DeclaredIn } from './DeclaredIn'
import { fileKeys } from '@/features/files/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// permalink's url building has its own tests in lib/declared-in.test.ts. What is
// covered here is the row around it: which of the three shapes it renders, and
// the rule that it says nothing rather than guessing. The sha it shows is the
// commit the fleet reconciled from, not the branch tip - those differ exactly
// when someone is mid-merge, which is when the row matters.

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function render(path: string | undefined, source: { repo: string; last_sha: string } | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(fileKeys.gitSource, source)

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <DeclaredIn path={path} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

const SOURCE = { repo: 'https://github.com/acme/config.git', last_sha: 'a1b2c3d4e5f6' }

describe('DeclaredIn', () => {
  it('links the path at the commit the fleet is running', () => {
    const markup = render('profiles/web.hcl', SOURCE)

    expect(markup).toContain(
      'href="https://github.com/acme/config/blob/a1b2c3d4e5f6/profiles/web.hcl"',
    )
    expect(text(markup)).toContain('profiles/web.hcl')
  })

  // The row turns "you cannot edit this here" from a limitation into the
  // product's argument, so the sentence has to actually say where to go instead.
  it('says where the edit belongs', () => {
    expect(text(render('profiles/web.hcl', SOURCE))).toContain('edit it there, not here')
  })

  // Abbreviated for the line, full in the hint - and the hint is rendered
  // sr-only by HintTooltip, so the whole sha survives tooltips being switched
  // off. A truncated sha with no way to see the rest is not a reference.
  it('abbreviates the sha on the line and keeps the whole one available', () => {
    const markup = render('profiles/web.hcl', SOURCE)

    expect(text(markup)).toContain('synced at a1b2c3d')
    expect(markup).toContain('a1b2c3d4e5f6')
    expect(markup).toContain('sr-only')
  })

  // An external link opening over the console loses whatever the operator was
  // looking at, and a bare target="_blank" hands the opener to the forge.
  it('opens the forge safely in a new tab', () => {
    const markup = render('profiles/web.hcl', SOURCE)

    expect(markup).toContain('target="_blank"')
    expect(markup).toContain('rel="noreferrer"')
  })

  // The new tab is announced inside the link's own name, so a screen reader
  // hears it before activating rather than discovering it afterwards.
  it('says the link opens a new tab, inside the link', () => {
    const markup = render('profiles/web.hcl', SOURCE)
    const anchor = /<a[^>]*>([\s\S]*?)<\/a>/.exec(markup)?.[1] ?? ''

    expect(text(anchor)).toContain('(opens in a new tab)')
  })

  // No path means the object predates the column and has not been re-synced, or
  // there is no git source at all. There is nothing true to say, so it says
  // nothing rather than rendering a row with a blank in it.
  it('renders nothing at all without a path', () => {
    expect(render(undefined, SOURCE)).toBe('')
    expect(render('', SOURCE)).toBe('')
  })

  // A forge whose browse url shape is unknown, or a local path as a development
  // stack uses. The path is still worth showing - it is where the object is
  // declared - but as plain text rather than a link that goes somewhere wrong.
  it('shows the path unlinked when it cannot build a trustworthy url', () => {
    const markup = render('profiles/web.hcl', {
      repo: '/srv/config',
      last_sha: 'a1b2c3d4e5f6',
    })

    expect(text(markup)).toContain('profiles/web.hcl')
    expect(markup).not.toContain('<a')
    expect(markup).toContain('<code')
  })

  // A git path is data. `Modules/Nginx.hcl` is a different file from
  // `modules/nginx.hcl`, and this row's whole claim is that the path is real
  // enough to click - so it must not be restated in a case the repo does not
  // use, wherever on a detail page the row ends up.
  it('exempts the path from the console’s lowercasing chrome', () => {
    expect(/<a[^>]*data-verbatim/.test(render('Modules/Nginx.hcl', SOURCE))).toBe(true)
    expect(
      /<code[^>]*data-verbatim/.test(
        render('Modules/Nginx.hcl', { repo: '/srv/c', last_sha: 'x' }),
      ),
    ).toBe(true)
  })

  // A templated path or a fully-qualified module name is one unbroken token, and
  // the row is a flex container: as a flex child at min-width:auto the path was
  // pinned to its own content width and pushed the row out of the narrow
  // supporting column it usually sits in.
  //
  // break-words rather than the break-all this used to assert. A wrapping-quality
  // render caught the difference: the deep path came out as
  // `environments/production/eu-central-1/profi`/`les/web-tier-prod.hcl`, a
  // segment sliced in half. WebKit treats a hyphen as a break opportunity, so
  // break-words takes the one in `web-tier` and keeps every segment readable,
  // while min-w-0 is still what lets the token yield at all.
  it('lets a long path break rather than widening its column', () => {
    const markup = render('modules/deeply/nested/very-long-template-name.hcl', SOURCE)
    const anchor = /<a[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? ''

    expect(anchor).toContain('break-words')
    expect(anchor).not.toContain('break-all')
    expect(anchor).toContain('min-w-0')
  })

  // Nothing synced yet: no commit to pin to, so no link and no "synced at"
  // claim either.
  it('omits the commit entirely when nothing has been synced', () => {
    const markup = render('profiles/web.hcl', null)

    expect(text(markup)).toContain('profiles/web.hcl')
    expect(text(markup)).not.toContain('synced at')
    expect(markup).not.toContain('<a')
  })
})
