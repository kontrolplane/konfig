import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const versionKeys = { controlplane: ['version', 'controlplane'] as const }

// The controlplane's build. Fetched once and kept: a build does not change under
// a running process, so the only way this becomes stale is a deployment, which
// reloads the console anyway. `retry: false` because a controlplane too old to
// serve /version at all is itself an answer — the skew check reads that as
// "cannot identify itself" and stays quiet rather than retrying a 404.
export const controlplaneVersionQuery = () =>
  queryOptions({
    queryKey: versionKeys.controlplane,
    queryFn: ({ signal }) => api.version.get({ signal }),
    staleTime: Infinity,
    retry: false,
  })
