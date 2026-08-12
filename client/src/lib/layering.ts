// Profiles and values are both layered onto an agent the same way: the
// controlplane lists them `ORDER BY priority ASC, name ASC` (pkg/queries) and
// applies them in that order, so a later layer wins a conflict — a value's key,
// a profile's resource. Ties on priority are therefore not arbitrary: the
// alphabetically later name wins, which is worth saying out loud rather than
// leaving an operator to guess.
export interface Layer {
  name: string
  priority: number
}

export function layerOrder(a: Layer, b: Layer): number {
  return a.priority - b.priority || a.name.localeCompare(b.name)
}

// Whether `other` is applied after `layer`, and so wins anything they both set.
export const winsOver = (other: Layer, layer: Layer) => layerOrder(other, layer) > 0
