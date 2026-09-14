/* eslint-disable react-refresh/only-export-components */
// A layout harness: render a real page, with real CSS, and look at it.
//
// This exists because the previous layout pass audited §6 by reading class
// chains and missed clipping that was plainly visible on screen - which is the
// predictable failure of that method. `truncate`, `overflow-hidden` and a fixed
// `h-*` all read as correct in source; they only fail against real content at a
// real width, and nothing in this repo's test setup renders at a width.
//
// So: server-render a page exactly as the feature tests do (seeded QueryClient,
// memory router, renderToStaticMarkup), inline the *built* stylesheet from
// dist/, and write an .html file. `qlmanage -t` then renders it through WebKit
// to a PNG, which is a real layout from a real engine and can simply be looked
// at. No new dependency, no browser to drive.
//
// Calibrated, because misreading the harness is how you invent bugs. Probed
// with a media-query page:
//
//   - the viewport is >=1024px and <1280px, so `sm:` `md:` `lg:` all apply and
//     `xl:` does not. That is a laptop render, which is the right default.
//   - JavaScript does not run. Quick Look renders statically, so there is no
//     scrollWidth/clientWidth measurement to be had and no way to auto-flag an
//     overflow. The output is looked at. That is the whole method.
//
// Two consequences for `width` below. Never set it above ~1024, or the page
// container is wider than the viewport, the render is cropped at the viewport
// edge, and the crop reads exactly like a clipped component - I produced that
// false positive before calibrating. And a small `width` narrows the *container*
// while `sm:`/`lg:` stay on, so it is desktop layout squeezed thin: a strict
// test for content overflow, and not a test of a breakpoint. Real breakpoint
// behaviour still needs a real browser.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { TooltipProvider } from '@/components/ui/tooltip'

const CLIENT = join(dirname(new URL(import.meta.url).pathname), '../..')

// The compiled stylesheet, which is the whole point: the token values, the 90%
// root, the lowercasing selectors and the custom --text-* steps are all in
// there, and a hand-written <style> would be testing something else. Read from
// dist/, so `npx vite build` has to have run - content-hashed, hence the glob.
function stylesheet(): string {
  const assets = join(CLIENT, 'dist/assets')
  const css = readdirSync(assets)
    .filter((f) => f.endsWith('.css'))
    .map((f) => join(assets, f))
  if (css.length === 0) throw new Error('no dist css - run `npx vite build` first')
  // Largest wins: that is the app stylesheet rather than any smaller chunk.
  const biggest = css.sort((a, b) => readFileSync(b).length - readFileSync(a).length)[0]
  return readFileSync(biggest, 'utf8')
}

// `retryOnMount: false` because React Query resets a failed query to pending as
// soon as an observer mounts, so a seeded failure would render as a skeleton.
// Same constant, same reason, as the feature tests.
//
// `staleTime: Infinity` is this harness's own addition, and it removes a false
// positive rather than a real one: the app's QueryClient sets 30s, but a bare
// client defaults to 0, so seeded data is stale on arrival and mounting an
// observer flips `isFetching` true. Pages that show a background-activity
// marker then render it over data that is sitting right there - the audit page
// printed "loading…" beside a full table - which looks exactly like a state bug
// and is not one.
const RETRYLESS = { retry: false, retryOnMount: false, staleTime: Infinity } as const

export interface PageCase {
  // File-safe name; becomes <out>/<name>.html and <out>/<name>.html.png.
  name: string
  // The route the page is mounted at, and the page component.
  path: string
  component: () => ReactElement | null
  // Seed the cache. Use client.setQueryData for loaded state; await a rejecting
  // prefetchQuery for a failed one.
  seed?: (client: QueryClient) => void | Promise<void>
  // Every other `to` the page links at. An unresolved one throws into the
  // router boundary and renders an empty string, which would look like a page
  // with no clipping at all.
  destinations?: readonly string[]
  // Page container width in px. Omit for the natural (wide) render.
  width?: number
  // Render on the dark theme instead.
  dark?: boolean
}

// Renders one case and writes the .html. Returns the path.
export async function writePage(page: PageCase, outDir: string): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  await page.seed?.(client)

  const rootRoute = createRootRoute()
  const others = (page.destinations ?? [])
    .filter((p) => p !== page.path)
    .map((p) => createRoute({ getParentRoute: () => rootRoute, path: p }))
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: page.path, component: page.component }),
      ...others,
    ]),
    history: createMemoryHistory({ initialEntries: [page.path] }),
  })
  await router.load()

  const markup = withDocument(() =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  )

  if (markup.length < 400) {
    throw new Error(`${page.name}: rendered ${markup.length} chars - the page threw`)
  }

  // The page is wrapped the way Layout wraps it (the p-6/p-8 inset and a flex
  // column), because the inset is part of the width every page actually gets.
  // No sidebar: it is a fixed 18rem that would only shift everything right.
  const width = page.width ? `width:${page.width}px;` : ''
  const html = `<!doctype html>
<html${page.dark ? ' class="dark"' : ''}><head><meta charset="utf-8"><style>
${stylesheet()}
/* A hairline on the page container, so a component that overruns the width the
   shell actually gives it is visible against a line rather than having to be
   judged against the image edge - which is the viewport crop, not a bug. */
.audit-frame { outline: 1px dashed color-mix(in oklch, currentColor 25%, transparent); }
</style></head>
<body class="bg-background text-foreground">
<div style="${width}" class="audit-frame mx-auto flex w-full flex-1 flex-col gap-4 p-6 md:p-8">
${markup}
</div>
</body></html>
`

  mkdirSync(outDir, { recursive: true })
  const file = join(outDir, `${page.name}.html`)
  writeFileSync(file, html)
  return file
}

// The pages that read the signed-in account go through lib/auth, which reads
// document.cookie at construction. There is no DOM here, so the document is the
// smallest thing that satisfies that read.
function withDocument<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had) {
    Object.defineProperty(globalThis, 'document', {
      value: { cookie: '' },
      configurable: true,
    })
  }
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

// Content that is realistic *and* long, which is the combination that finds
// clipping. Every one of these is a shape the controlplane really produces.
export const LONG = {
  hostname: 'web-edge-07.eu-central-1.prod.internal',
  path: '/etc/traefik/dynamic/middlewares-ratelimit.yml',
  module: 'platform/observability/node-exporter',
  selector: 'role=edge,environment=production,datacentre=eu-central-1',
  sha: '9f2c4a7e1b83d5604fa219c8e73b0d4152a6e8f9',
  email: 'platform-engineering-oncall@kontrolplane.example',
  name: 'Ada Lovelace-Hinterberger',
  action: 'organisation.member_role_updated',
  cve: 'CVE-2026-21984',
  command: 'systemctl restart traefik && journalctl -u traefik -n 200 --no-pager',
  error:
    'dial tcp 10.4.19.203:4222: connect: connection refused (after 3 attempts over 1.4s); the agent did not acknowledge the dispatch',
} as const
