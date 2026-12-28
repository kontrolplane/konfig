// Whether this controlplane has the patch feature turned on at all.
//
// The whole feature - the patch page, the per-host packages tab, the advisory
// panel - is off unless the deployment set KONFIG_ADVISORIES_ENABLED, because
// opting into it is the same decision as agreeing to the advisory lookup. The
// console has to be told, and it is told by the one surface that keeps answering
// while the feature is off: GET /vulnerabilities returns a report carrying
// `enabled`, which is exactly the question, so this costs no endpoint of its own
// and no second round trip (the advisory panel reads the same cached query).
//
// `resolved` is the half that is easy to forget. Before the report arrives the
// answer is not "off", it is "not yet", and a page that treats the two the same
// flashes "not found" on every reload before deciding it exists after all. The
// sidebar needs no such care: an entry it has not offered yet is invisible,
// which is what it wants anyway.

import { useQuery } from '@tanstack/react-query'

import type { VulnerabilityReport } from '@/lib/api/types'
import { vulnerabilitiesQuery } from './queries'

export interface PatchFeature {
  /** True only once the controlplane has said so. */
  enabled: boolean
  /** False while the answer is still in flight. */
  resolved: boolean
  /**
   * True when the report could not be fetched at all, so `enabled` is a
   * fallback rather than an answer.
   */
  failed: boolean
}

// A failed read resolves to "off": a console that cannot reach the controlplane
// must not offer a page that will not load either.
//
// `failed` is the half that has to travel with it. "off" and "we could not ask"
// are the same boolean here and must not be the same sentence on screen: the
// patch page read `enabled` alone and answered "page not found" to an operator
// whose controlplane was merely unreachable - a page that exists, telling them
// it does not, on the one feature where the wrong reading is somebody believing
// their fleet is patched. Every surface that only *offers* the feature (the
// sidebar, the agent overview's patch cell, the dashboard band) still wants
// `enabled` on its own: a hidden entry is the right answer to both, because an
// entry pointing at a page that cannot load is worse than no entry. It is the
// pages that have already been navigated to that owe the distinction.
//
// `select` narrows the subscription to the one boolean every caller reads. The
// sidebar, the fleet list, the dashboard and an agent's page all call this, and
// without it each of them re-rendered whenever the advisory report changed -
// thousands of advisories re-matched upstream, none of which alters whether the
// feature is on. With it, React Query compares the selected boolean and leaves
// those surfaces alone; the cache entry (and the advisory panel reading the full
// report from it) is unaffected. Module-level so the reference is stable and the
// selector is not re-run on every render.
const selectEnabled = (report: VulnerabilityReport) => report.enabled === true

export function usePatchFeature(): PatchFeature {
  const { data, isSuccess, isError } = useQuery({
    ...vulnerabilitiesQuery(),
    select: selectEnabled,
  })
  return { enabled: data === true, resolved: isSuccess || isError, failed: isError }
}
