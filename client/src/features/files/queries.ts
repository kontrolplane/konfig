// Query factories for the file store and its git source.

import { queryOptions } from '@tanstack/react-query'
import { api, ApiError, requestText } from '@/lib/api'

export const fileKeys = {
  all: ['files'] as const,
  content: (name: string) => ['files', 'content', name] as const,
  gitSource: ['git-source'] as const,
}

// The store's inventory and the repo behind it are config, not telemetry: they
// change when someone syncs or uploads, which is not something that happens
// while an operator reads the page. Without a staleTime every visit to /files
// and every visit to /source (whose inventory pulls this list among six others)
// refetched at the default staleTime: 0, so a return trip repainted from the
// network instead of from the cache it already had.
const CONFIG_STALE_TIME = 30_000

export const filesQuery = () =>
  queryOptions({
    queryKey: fileKeys.all,
    queryFn: () => api.files.list(),
    staleTime: CONFIG_STALE_TIME,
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
    // A 404 is the answer, so it is never retried; anything else is a blip worth
    // one or two more attempts before a page commits to "could not load".
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
    staleTime: CONFIG_STALE_TIME,
  })

// An artifact's bytes, for the preview and the download.
//
// `requestText` rather than `request`: that one JSON-decodes every body, and
// `GET /files/{name}` answers with the raw artifact - an nginx.conf, a shell
// script, a certificate - which would throw on the way in. Everything else is
// the same contract, because both go through the same send: the Authorization
// cookie rides along, an expired session still bounces to login, and a failure
// still surfaces as the ApiError the rest of the console knows how to report.
export async function fetchFileContent(name: string): Promise<string> {
  return requestText(`/files/${encodeURIComponent(name)}`)
}

// Fetched only when a preview is actually opened (`enabled` at the call site):
// the store holds artifacts that are megabytes of bytes, so the list must never
// pull their contents just to render a table of names.
export const fileContentQuery = (name: string) =>
  queryOptions({
    queryKey: fileKeys.content(name),
    queryFn: () => fetchFileContent(name),
    staleTime: CONFIG_STALE_TIME,
  })
