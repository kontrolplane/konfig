import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { DeclaredIn, permalink } from './DeclaredIn'
import { fileKeys } from '@/features/files/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// Two things, both from this module: permalink's url building, and the row
// around it - which of the three shapes it renders, and the rule that it says
// nothing rather than guessing. The sha it shows is the commit the fleet
// reconciled from, not the branch tip - those differ exactly when someone is
// mid-merge, which is when the row matters.
//
// The permalink cases lived in lib/declared-in.test.ts, which tested a component
// export from a directory that owns nothing of the sort; the only thing keeping
// it findable was a cross-reference in this file's header.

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

  // Without a path there are two situations, and only one of them is silent.
  //
  // With a source connected, the object came from it and only the filename is
  // missing - so the row still says the part that is true, which is the whole
  // reason it exists: this is managed as code, and here is where it changes.
  // Values carry no document path at all today, so returning null for both
  // situations left that page with no answer to "where is the edit button".
  it('names the source when there is no path but a source is connected', () => {
    const markup = render(undefined, SOURCE)
    expect(markup).toContain('your git source')
    expect(markup).toContain('edit it there, not here')
    // No filename means no permalink to offer, rather than a link to nowhere.
    expect(markup).not.toContain('<a')
    expect(render('', SOURCE)).toContain('your git source')
  })

  // Nothing connected: the object was created through the api, and claiming it
  // was declared in a git source would be a lie.
  it('renders nothing when there is no path and no source', () => {
    expect(render(undefined, null)).toBe('')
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

  // Nothing synced yet: no commit to pin to, so no link and no "synced at"
  // claim either.
  it('omits the commit entirely when nothing has been synced', () => {
    const markup = render('profiles/web.hcl', null)

    expect(text(markup)).toContain('profiles/web.hcl')
    expect(text(markup)).not.toContain('synced at')
    expect(markup).not.toContain('<a')
  })

  // The row renders before the git source query resolves. Without a placeholder
  // the "synced at" chip appeared mid-sentence when the data landed and reflowed
  // the paragraph under the reader, on every detail-page mount.
  it('holds the chip’s width while the git source is still loading', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <DeclaredIn path="profiles/web.hcl" />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    expect(markup).toContain('data-slot="skeleton"')
    expect(text(markup)).not.toContain('synced at')
  })
})

// The link has to point at the commit the fleet is running, and it has to
// refuse rather than guess: a wrong permalink sends an operator to edit the
// wrong thing, which is worse than showing a path with no link at all.
describe('permalink', () => {
  it('builds a commit-pinned url for the forges konfig clones', () => {
    expect(permalink('https://github.com/acme/config.git', 'a1b2c3d', 'profiles/web.hcl')).toBe(
      'https://github.com/acme/config/blob/a1b2c3d/profiles/web.hcl',
    )
    expect(permalink('https://gitlab.com/acme/config', 'sha', 'modules/nginx.hcl')).toBe(
      'https://gitlab.com/acme/config/blob/sha/modules/nginx.hcl',
    )
  })

  it('rewrites an ssh clone url, which is what most repos are cloned with', () => {
    expect(permalink('git@github.com:acme/config.git', 'sha', 'konfig.hcl')).toBe(
      'https://github.com/acme/config/blob/sha/konfig.hcl',
    )
  })

  // The cases with no link are a forge whose browse url shape is unknown, a local
  // path as the e2e and a development stack use, and nothing synced yet, where no
  // sha means no commit to pin to.
  it('gives no link rather than a wrong one', () => {
    expect(permalink('https://git.internal/acme/config', 'sha', 'x.hcl')).toBeUndefined()
    expect(permalink('/srv/config', 'sha', 'x.hcl')).toBeUndefined()
    expect(permalink('https://github.com/acme/config', '', 'x.hcl')).toBeUndefined()
    expect(permalink('https://github.com/acme/config', 'sha', '')).toBeUndefined()
  })
})
