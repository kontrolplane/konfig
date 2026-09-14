import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { VulnerabilityReport } from '@/lib/api/types'
import { usePatchFeature } from './enabled'
import { patchKeys } from './queries'

// usePatchFeature is one boolean and one guard, and the guard is the whole
// point. The patch page, the advisory panel and the per-agent packages tab are
// all gated on it, and each of them renders `NotFound` when it says no - so the
// difference between "off" and "we have not been told yet" is the difference
// between a page that loads and a page that flashes "not found" at every
// operator on every reload before deciding it exists after all.
//
// It is a hook, so it is exercised through a one-line probe rendered to a
// string: the same no-DOM harness the rest of the console's render tests use,
// with nothing on screen but the two flags.

// `retryOnMount: false` is not tidiness, it is what makes a failed read
// observable at all. React Query optimistically resets a failed query to
// pending the moment an observer mounts, because it intends to retry it - so a
// cache seeded with an error renders as though it were still loading, and every
// assertion about error copy passes against a skeleton instead.
const RETRYLESS = { retry: false, retryOnMount: false } as const

function Probe() {
  const { enabled, resolved, failed } = usePatchFeature()
  return <span>{`enabled=${enabled} resolved=${resolved} failed=${failed}`}</span>
}

// read builds the client the probe reads. `set` is given it so a test can leave
// the query untouched (still in flight) or push it into a failed state, which no
// `setQueryData` can express.
async function read(
  set: (client: QueryClient) => unknown,
): Promise<{ enabled: boolean; resolved: boolean; failed: boolean }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  await set(client)

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  )

  return {
    enabled: markup.includes('enabled=true'),
    resolved: markup.includes('resolved=true'),
    failed: markup.includes('failed=true'),
  }
}

// The failed read: the query is genuinely run and genuinely rejected, so the
// cache entry lands in the same state an unreachable controlplane leaves behind
// rather than one hand-assembled to look like it. prefetchQuery swallows the
// rejection, which is what makes it usable as a fixture.
const fail = (client: QueryClient) =>
  client.prefetchQuery({
    queryKey: patchKeys.vulnerabilities(undefined),
    queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
  })

const report = (fields: Partial<VulnerabilityReport>): VulnerabilityReport =>
  ({
    enabled: false,
    inventoried_hosts: 0,
    total_hosts: 0,
    vulnerabilities: [],
    ...fields,
  }) as VulnerabilityReport

describe('whether this deployment has the patch feature', () => {
  it('is on once the controlplane says so', async () => {
    const feature = await read((c) =>
      c.setQueryData(patchKeys.vulnerabilities(undefined), report({ enabled: true })),
    )

    expect(feature).toEqual({ enabled: true, resolved: true, failed: false })
  })

  // A deployment that never set KONFIG_ADVISORIES_ENABLED gets a report that
  // still arrives and still answers - the answer is just no. Resolved, so the
  // gated pages can go ahead and render "not found" rather than hanging.
  it('is off once the controlplane says so, and that is a resolved answer', async () => {
    const feature = await read((c) =>
      c.setQueryData(
        patchKeys.vulnerabilities(undefined),
        report({ enabled: false, error: 'advisory lookup is not configured' }),
      ),
    )

    expect(feature).toEqual({ enabled: false, resolved: true, failed: false })
  })

  // The state this hook exists for. Before the report lands the answer is not
  // "off", it is "not yet": a page that treats the two the same shows its
  // not-found card for one paint and then replaces it with the real page, which
  // teaches an operator to distrust both.
  it('is unresolved while the report is still in flight', async () => {
    expect(await read(() => {})).toEqual({ enabled: false, resolved: false, failed: false })
  })

  // A failed read resolves to off rather than staying unresolved forever. The
  // alternative is a console that cannot reach the controlplane rendering
  // nothing at all on these routes - a blank page, which says less than the
  // not-found card does.
  it('resolves to off when the report could not be fetched', async () => {
    expect(await read(fail)).toEqual({ enabled: false, resolved: true, failed: true })
  })

  // `enabled` is compared against `true` rather than being coerced, so a report
  // that omits the field, or carries a truthy value that is not a boolean,
  // leaves the feature off. The gate opens on an explicit yes and nothing else,
  // because the wrong direction here offers pages the controlplane will 404.
  it('stays off for a report that does not say yes in so many words', async () => {
    for (const enabled of [undefined, null, 'true', 1]) {
      const feature = await read((c) =>
        c.setQueryData(patchKeys.vulnerabilities(undefined), {
          ...report({}),
          enabled: enabled as unknown as boolean,
        }),
      )

      expect(feature).toEqual({ enabled: false, resolved: true, failed: false })
    }
  })

  // The distinction `failed` exists for, asserted as a difference rather than as
  // two absolute readings: "this deployment never turned the feature on" and "we
  // could not ask" are the same `enabled: false`, and a page holding only that
  // boolean told an operator with an unreachable controlplane that the patch
  // page does not exist. Both still resolve, and both still keep the feature
  // off, so every surface that merely *offers* the page is unaffected.
  it('tells a feature that is off apart from one it could not ask about', async () => {
    const off = await read((c) =>
      c.setQueryData(patchKeys.vulnerabilities(undefined), report({ enabled: false })),
    )
    const unreachable = await read(fail)

    expect(off.failed).toBe(false)
    expect(unreachable.failed).toBe(true)
    expect(off).not.toEqual(unreachable)
    expect([off.enabled, unreachable.enabled]).toEqual([false, false])
    expect([off.resolved, unreachable.resolved]).toEqual([true, true])
  })
})
