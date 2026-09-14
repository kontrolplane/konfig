// The file store page's own formatting and copy, apart from the view.
//
// Both halves are the page's rather than a primitive's, and both are worth
// testing without standing up a router, a query client and an auth provider to
// reach them:
//
//   - `formatBytes` produces the string index.css names as the motivating
//     example for `data-verbatim` ("1.5 KB" reaching an operator as "1.5 kb"),
//     so its exact output is the thing worth pinning.
//   - the first-run panel's wording is what `features/list-failure.test.tsx`
//     asserts must not appear on a failed fetch, so it is also the string a
//     second test would otherwise re-type - and a re-typed expectation keeps
//     passing after the page's wording moves on, which is the one way that test
//     could quietly stop being about the page at all.

import type { ComponentType, ReactNode } from 'react'
import { FileBracesCorner } from 'lucide-react'

// A size an operator can read at a glance.
//
// Binary steps carrying the units every shell tool prints (`du -h`, `ls -lh`),
// because this number is read against what a host reports far more often than
// against a disk manufacturer's definition of a megabyte. The strictly correct
// "KiB"/"MiB" was the alternative and was rejected for that: it is a unit no
// operator sees anywhere else on the machine they are comparing against.
//
// The casing is the whole reason this has a comment. "KB" is a unit - data, not
// chrome - so every call site that lands it inside one of index.css's
// lowercasing selectors owes it a `data-verbatim`, or the console restates a
// size it was told in a casing nobody uses.
export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

// The first-run panel: what the store is, and how something gets into it. A
// git source sync is the only way in from the console's side - the API has a
// PUT, but it is the cli's path - so the sentence names the sync rather than
// offering an upload this page cannot do.
export const ARTIFACTS_EMPTY: {
  icon: ComponentType<{ className?: string }>
  title: string
  hint: ReactNode
} = {
  icon: FileBracesCorner,
  title: 'no artifacts yet',
  hint: 'sync a git source to fill the store.',
}
