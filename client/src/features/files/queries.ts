// Query factories for the file store and its git source.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const fileKeys = {
  all: ['files'] as const,
  gitSource: ['git-source'] as const,
}

export const filesQuery = () =>
  queryOptions({
    queryKey: fileKeys.all,
    queryFn: ({ signal }) => api.files.list({ signal }),
  })

export const gitSourceQuery = () =>
  queryOptions({
    queryKey: fileKeys.gitSource,
    // A 404 (no source configured) is a normal state, not an error to retry.
    queryFn: ({ signal }) => api.gitSource.get({ signal }).catch(() => null),
    retry: false,
  })
