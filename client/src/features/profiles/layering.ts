// Profiles and values are both layered onto an agent the same way: the
// controlplane lists them `ORDER BY priority ASC, name ASC` (pkg/queries) and
// applies them in that order, so a later layer wins a conflict: a value's key,
// a profile's resource. Ties on priority are therefore not arbitrary: the
// alphabetically later name wins, which is worth saying out loud rather than
// leaving an operator to guess.
export interface Layer {
  name: string
  priority: number
}

// Names are compared against a *fixed* locale, not the reader's.
//
// `a.name.localeCompare(b.name)` with no locale argument resolves against the
// runtime's default, and the pages built on this comparator do not sort a list
// for cosmetic reasons - they tell an operator which profile or value set wins a
// conflict. So a fleet holding `öst` and `west` at the same priority named a
// different winner depending on whose browser was open (a Swedish locale sorts
// `ö` after `z`, an English one beside `o`), and the same console then disagreed
// with itself about what the machine will get. An attribution that changes with
// who is looking at it is worse than one that is merely arguable.
//
// 'en' is the fixed choice because it is what the controlplane's collation
// agrees with on the cases that differ - a default Postgres cluster is created
// with a UTF-8 locale, where `Base` sorts before `apply` exactly as this does,
// and *not* in code-point order, which would put every capitalised name ahead of
// every lowercase one. The rejected alternative was comparing the raw strings
// (`a.name < b.name`): it is locale-independent and it is the wrong answer,
// because it disagrees with the database for any fleet that capitalises a name.
const byName = new Intl.Collator('en')

export function layerOrder(a: Layer, b: Layer): number {
  // `||` rather than a branch on the difference, and it carries a second job: a
  // priority the wire sent as null or absent reaches this as NaN, and a
  // comparator that returns NaN makes Array.prototype.sort's result
  // implementation-defined - which is the one thing an order an operator reads
  // as provenance must never be. NaN is falsy, so a broken priority falls
  // through to the name and the list stays deterministic.
  return a.priority - b.priority || byName.compare(a.name, b.name)
}

// Whether `other` is applied after `layer`, and so wins anything they both set.
export const winsOver = (other: Layer, layer: Layer) => layerOrder(other, layer) > 0
