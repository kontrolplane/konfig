// Query factories for the file store and its git source.

import { queryOptions } from '@tanstack/react-query'
import { api, ApiError } from '@/lib/api'

export const fileKeys = {
  all: ['files'] as const,
  gitSource: ['git-source'] as const,
}

export const filesQuery = () =>
  queryOptions({
    queryKey: fileKeys.all,
    queryFn: () => api.files.list(),
  })

export const gitSourceQuery = () =>
  queryOptions({
    queryKey: fileKeys.gitSource,
    // A 404 (no source configured) is a normal state, not an error to retry.
    //
    // Only a 404, though. This used to swallow every failure into `null`, which
    // made "no source configured" and "the controlplane is unreachable" the same
    // value: the source page's isError branch became dead code, an outage
    // rendered the connect-a-repository form as though nothing had ever been
    // set up, and the files page went on offering deletes the controlplane would
    // refuse. Rethrowing everything else lets each page tell the two apart.
    queryFn: () =>
      api.gitSource.get().catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      }),
    retry: false,
  })
