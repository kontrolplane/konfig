// Query factory for the signed-in user. No polling; the profile is stable and
// updates flow through mutations that invalidate this key.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const userKeys = {
  current: ['user'] as const,
}

export const userQuery = () =>
  queryOptions({
    queryKey: userKeys.current,
    queryFn: () => api.user.get(),
  })
