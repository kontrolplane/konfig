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

import { vulnerabilitiesQuery } from './queries'

export interface PatchFeature {
  /** True only once the controlplane has said so. */
  enabled: boolean
  /** False while the answer is still in flight. */
  resolved: boolean
}

export function usePatchFeature(): PatchFeature {
  const { data, isSuccess, isError } = useQuery(vulnerabilitiesQuery())
  // A failed read resolves to "off": a console that cannot reach the
  // controlplane must not offer a page that will not load either.
  return { enabled: data?.enabled === true, resolved: isSuccess || isError }
}
