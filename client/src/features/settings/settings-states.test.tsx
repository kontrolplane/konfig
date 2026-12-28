import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ApiError, TRANSPORT_ERROR_MESSAGE, TRANSPORT_STATUS } from '@/lib/api'
import { TooltipProvider } from '@/components/ui/tooltip'
import { versionKeys } from '@/features/settings/queries'
import type { BuildInfo } from '@/features/settings/version'
import { BuildVersions } from '@/features/settings/components/BuildVersions'
import { View } from './views/View'

// The settings page had no loading, error or empty reading anywhere: it renders
// two preferences (synchronous, so genuinely stateless) and one read of the
// controlplane's build, and that read had exactly two branches - `isError`, and
// everything else. Everything else meant "in flight" and "answered" were one
// state, which is the version-skew check's worst possible failure: a comparison
// that has not happened yet reading as a comparison that has.
//
// So these tests are about which of six readings renders, and above all that
// none of the four "we have no answer" ones can be mistaken for the one that
// says the two builds agree.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off, every seeded failure below renders as a skeleton and every error
// assertion passes against two grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const CONTROLPLANE: BuildInfo = {
  version: 'v1.4.0',
  commit: 'fedcba0987654321',
  date: '2026-08-16T00:00:00Z',
  go: 'go1.25.1',
  platform: 'linux/arm64',
}

const build = (version: string, over: Partial<BuildInfo> = {}): BuildInfo => ({
  version,
  commit: 'abcdef1234567890',
  date: '2026-08-16T00:00:00Z',
  ...over,
})

// How the /version read can land. `answered` seeds the cache; the three failures
// are prefetched with a real rejection carrying the ApiError the api layer would
// have produced, because the component reads `kind` and `status` off it to tell
// "never arrived" from "answered badly" - a distinction a hand-rolled Error
// cannot carry.
type Seed =
  | { mode: 'pending' }
  | { mode: 'answered'; build?: BuildInfo }
  | { mode: 'unreachable' }
  | { mode: 'not-served' }
  | { mode: 'refused' }

const failures: Record<string, ApiError> = {
  unreachable: new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport' }),
  'not-served': new ApiError(404, 'Not Found'),
  refused: new ApiError(503, 'Something went wrong on our end. Please try again.'),
}

async function client(seed: Seed): Promise<QueryClient> {
  const queryClient = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (seed.mode === 'answered') {
    queryClient.setQueryData(versionKeys.controlplane, seed.build)
  } else if (seed.mode !== 'pending') {
    await queryClient.prefetchQuery({
      queryKey: versionKeys.controlplane,
      queryFn: () => Promise.reject(failures[seed.mode]),
    })
  }

  return queryClient
}

function strip(markup: string): string {
  // A thrown render is an empty string, which contains none of the copy below
  // and would satisfy every `not.toContain` without rendering anything.
  expect(markup.length).toBeGreaterThan(500)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

// The whole page, which is how the two preference selects get exercised at all:
// there is no jsdom here, so what is testable about them is that they render,
// with the theme in force as their value, rather than that they can be clicked.
async function pageMarkup(seed: Seed): Promise<string> {
  const queryClient = await client(seed)

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <View />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

async function page(seed: Seed): Promise<string> {
  return strip(await pageMarkup(seed))
}

// The build panel on its own, with the console build passed in. vite's `define`
// hands a test run the local "dev" stamp, so through the page every reading
// collapses to "unstamped" and the three that matter are unreachable.
async function panel(consoleBuild: BuildInfo, seed: Seed): Promise<string> {
  const queryClient = await client(seed)

  return strip(
    renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <div>
            <BuildVersions build={consoleBuild} />
          </div>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  )
}

const AGREE = 'both sides report'
const DISAGREE = 'these two builds do not match'
const UNSTAMPED = 'nothing to compare'
const NOT_ASKED = 'were not compared'

describe('the settings page', () => {
  it('renders both preferences with the value in force', async () => {
    const markup = await pageMarkup({ mode: 'answered', build: CONTROLPLANE })

    expect(strip(markup)).toContain('theme')
    expect(strip(markup)).toContain('tooltips')
    // The stores' server snapshots, which are also the app's defaults, asserted
    // against the trigger's own slot rather than the page: both triggers used to
    // render empty here. Radix resolves a SelectValue from the selected item's
    // own text, and that lookup does not happen until the items have registered
    // - so on first paint each control read as a preference nobody had set, on
    // the page whose whole job is naming the current one.
    expect(markup).toMatch(/data-slot="select-value"[^>]*>dark</)
    expect(markup).toMatch(/data-slot="select-value"[^>]*>on</)
  })

  it('says it is asking while the build read is in flight', async () => {
    const body = await page({ mode: 'pending' })

    expect(body).toContain('asking the controlplane which build it is')
    expect(body).not.toContain(AGREE)
    expect(body).not.toContain(UNSTAMPED)
  })

  it('reports a failed build read rather than explaining it away', async () => {
    const body = await page({ mode: 'unreachable' })

    expect(body).toContain("the controlplane's build could not be read")
    expect(body).toContain(NOT_ASKED)
    expect(body).not.toContain(AGREE)
    // The specific lie: `compareBuilds(build, undefined)` answers "unknown", and
    // "unknown" renders as a sentence about the *builds* being unstamped. Said
    // after a failed request it is the console explaining away its own silence.
    expect(body).not.toContain(UNSTAMPED)
  })
})

describe('the version skew check', () => {
  it('reads agreement, disagreement and silence as three different things', async () => {
    const agreed = await panel(build('v1.4.0'), { mode: 'answered', build: CONTROLPLANE })
    const skewed = await panel(build('v1.5.0'), { mode: 'answered', build: CONTROLPLANE })
    const asking = await panel(build('v1.4.0'), { mode: 'pending' })

    expect(agreed).toContain(AGREE)
    expect(agreed).not.toContain(DISAGREE)

    expect(skewed).toContain(DISAGREE)
    expect(skewed).toContain('redeploy whichever is behind')
    expect(skewed).not.toContain(AGREE)

    expect(asking).not.toContain(AGREE)
    expect(asking).not.toContain(DISAGREE)

    // Three readings, three renders. A component that threw would be an empty
    // string thrice and satisfy every negative assertion above.
    expect(new Set([agreed, skewed, asking]).size).toBe(3)
  })

  // The assertion this file exists for. A skew check that reports "in sync"
  // because the request failed is worse than not having one: it sends an
  // operator chasing a missing field through their config repo, their agents and
  // their git source, having been told the one thing that would have explained
  // it is fine.
  it.each(['unreachable', 'not-served', 'refused'] as const)(
    'never reads as in sync when the request %s',
    async (mode) => {
      const body = await panel(build('v1.4.0'), { mode })

      expect(body).not.toContain(AGREE)
      expect(body).not.toContain(DISAGREE)
      expect(body).toContain('not reported')
    },
  )

  // ...and the three silences are three sentences, because they send an operator
  // to three different places: the network, an upgrade, and the controlplane's
  // own logs.
  it('distinguishes the three ways of having no answer', async () => {
    const bodies = await Promise.all(
      (['unreachable', 'not-served', 'refused'] as const).map((mode) =>
        panel(build('v1.4.0'), { mode }),
      ),
    )

    expect(bodies[0]).toContain('did not arrive')
    expect(bodies[1]).toContain('predates this check')
    expect(bodies[2]).toContain('not with a build it could name')
    expect(new Set(bodies).size).toBe(3)
  })

  // A controlplane that answered 404 predates GET /version, which is an answer
  // and not a fault: it raises nothing, but it is still not agreement.
  it('treats a controlplane too old to serve /version as an answer', async () => {
    const body = await panel(build('v1.4.0'), { mode: 'not-served' })

    expect(body).toContain('nothing was compared')
    expect(body).not.toContain("the controlplane's build could not be read")
  })

  it('stays quiet on a development stack', async () => {
    const body = await panel(build('dev'), { mode: 'answered', build: CONTROLPLANE })

    expect(body).toContain(UNSTAMPED)
    expect(body).not.toContain(DISAGREE)
    expect(body).not.toContain(AGREE)
  })

  // A version string is data, and `[data-slot='badge']` is one of index.css's
  // lowercasing selectors: "v3.7.13-RC2" rendered as "v3.7.13-rc2" names a tag
  // that does not exist, on the one panel an operator reads to find out which
  // build they are running.
  it('keeps a version string in the case it was cut with', async () => {
    const version = 'v3.7.13-RC2'
    const body = await panel(build(version), { mode: 'answered', build: build(version) })

    expect(body).toContain(version)

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={await client({ mode: 'answered', build: build(version) })}>
        <TooltipProvider>
          <BuildVersions build={build(version)} />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    expect(markup).toMatch(/data-verbatim[^>]*>v3\.7\.13-RC2</)
  })

  // A dirty checkout is a local build. Two sides can report the same version and
  // run different code, which is worth saying - and worth not warning about,
  // since the person holding the modified tree is the one who modified it.
  it('reads a modified build as local rather than as skew', async () => {
    const dirty = build('v1.4.0', { modified: true })
    const body = await panel(dirty, { mode: 'answered', build: build('v1.4.0') })

    expect(body).toContain('(modified)')
    expect(body).toContain('it is a local build')
    expect(body).toContain(AGREE)
    expect(body).not.toContain(DISAGREE)
  })

  // The malformed-answer case, end to end: `.trim()` on a number used to throw
  // out of the middle of this render, which the router turns into a blank page.
  it('survives a controlplane that answers with no version at all', async () => {
    const body = await panel(build('v1.4.0'), {
      mode: 'answered',
      build: { commit: 7 } as unknown as BuildInfo,
    })

    expect(body).toContain('not reported')
    expect(body).not.toContain(AGREE)
  })
})

// The two controls the build card offers beyond its readings. A failed read
// gets a retry in place, because "reload" throws the page away to re-ask one
// request; and the card can be copied for a bug report, but not while the
// controlplane is still being asked - a "not reported" on the clipboard that
// really meant "not yet" is a wrong report.
describe('the build card controls', () => {
  it('offers a retry on both failed readings and nowhere else', async () => {
    for (const mode of ['unreachable', 'refused'] as const) {
      expect(await panel(build('v1.4.0'), { mode })).toContain('try again')
    }
    expect(await panel(build('v1.4.0'), { mode: 'not-served' })).not.toContain('try again')
    expect(await panel(build('v1.4.0'), { mode: 'answered', build: CONTROLPLANE })).not.toContain(
      'try again',
    )
  })

  it('offers the build details for copying once the controlplane has answered', async () => {
    expect(await panel(build('v1.4.0'), { mode: 'answered', build: CONTROLPLANE })).toContain(
      'copy build details',
    )
    expect(await panel(build('v1.4.0'), { mode: 'unreachable' })).toContain('copy build details')
    expect(await panel(build('v1.4.0'), { mode: 'pending' })).not.toContain('copy build details')
  })
})
