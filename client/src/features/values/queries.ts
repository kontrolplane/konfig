// Query factories for values. Values are config data (no polling): the keys +
// `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const valueKeys = {
  all: ['values'] as const,
}

// The whole set of declarations. One list read serves both pages: there is no
// per-value endpoint (see lib/api - `values` is a single `list`), so the detail
// page finds its set in this array, which is also why a value that is genuinely
// gone reaches that page as a successful query holding no match rather than as a
// 404.
//
// No `placeholderData: (previous) => previous`, deliberately, and for the same
// reason features/agents/queries.ts gives: the standard asks for it wherever a
// user-driven filter is part of the key, and the values list filters this array
// in the browser. The key never changes as the operator types, so there is no
// key switch to bridge, and adding the option would read as a guarantee that a
// filter moved server-side would not actually inherit - that move has to add the
// key segment and this option together.
export const valuesQuery = () =>
  queryOptions({
    queryKey: valueKeys.all,
    queryFn: ({ signal }) => api.values.list({ signal }),
  })
