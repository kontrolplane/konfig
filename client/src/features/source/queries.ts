// The source page's read of the git source.
//
// It does not define a key. `fileKeys.gitSource` is reused deliberately, so
// this and `features/files/queries.ts`' `gitSourceQuery()` are one cache entry:
// the sync/set/remove mutations here invalidate that prefix, the fleet list,
// the dashboard, the files page and DeclaredIn all read it, and a second key
// under a `source` namespace would have given this page its own copy that
// nothing else in the console refreshes. It is also why there is no new root
// key to add to `features/query-keys.test.ts`, which that file could not be
// taught from here anyway.
//
// What differs is the queryFn, and it is the whole reason this file exists.
// `gitSourceQuery()` catches *every* failure into `null`:
//
//   queryFn: () => api.gitSource.get().catch(() => null)
//
// which is right for the four surfaces that only ask "is anything declared in
// git" - they hide a link and carry on - and wrong on this page, the one page
// where the difference is the page. `null` is also what an organisation with no
// repository looks like, so an unreachable controlplane rendered "no git source
// connected" together with a form inviting an operator to re-enter the
// repository their whole fleet is configured from. The view has an `isError`
// branch for exactly that; with the error swallowed in the queryFn, the branch
// was unreachable code.
//
// Only a 404 is a `null`: that is the controlplane's answer for "no git source
// configured" (pkg/handlers/git_source.go), which is a state and not a failure.
// Everything else - a transport failure, a 500, a body that would not parse -
// is thrown, so `isError` means what it says.
//
// Retry is left to the client default (`shouldRetryRead`): one extra attempt
// for a transport failure or a 5xx, none for a 4xx. The `retry: false` on the
// shared factory only ever described the 404, and the 404 never reaches a retry
// decision now that it resolves.

import { queryOptions } from '@tanstack/react-query'

import { api, isApiError } from '@/lib/api'
import { fileKeys } from '@/features/files/queries'

export const sourceGitQuery = () =>
  queryOptions({
    queryKey: fileKeys.gitSource,
    queryFn: async ({ signal }) => {
      try {
        return await api.gitSource.get({ signal })
      } catch (error) {
        if (isApiError(error) && error.status === 404) return null
        throw error
      }
    },
  })
