// Query factory for the signed-in user. No polling; the profile is stable and
// updates flow through mutations that invalidate this key.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const userKeys = {
  // The feature's prefix, which is what a mutation invalidates. Identical to
  // `current` today because there is exactly one read here, and named anyway:
  // §7 asks for invalidation by prefix, and a call site that says
  // `invalidateQueries({ queryKey: userKeys.all })` keeps working the day a
  // second read is cached under ['user', …]. One that spelled `current` would
  // quietly stop covering it.
  all: ['user'] as const,
  current: ['user'] as const,
}

export const userQuery = () =>
  queryOptions({
    queryKey: userKeys.current,
    queryFn: ({ signal }) => api.user.get({ signal }),
  })
