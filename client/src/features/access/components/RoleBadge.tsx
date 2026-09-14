import type { Role } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// Organisation role shown as a uniform neutral pill, so roles read consistently
// across the access pages (the label itself conveys the privilege level).
//
// data-verbatim because `[data-slot='badge']` is one of index.css's lowercasing
// selectors and what sits in this one is not our word. `Role` is the console's
// own narrowing of a field the wire types as a bare `string` (lib/api/types.ts
// says so), so a controlplane that answers `Owner` reaches this component as
// `Owner` and would be re-cased to `owner` - the console quietly restating the
// thing that decides who can remove whom.
// `shape="block"` plus a cap, for the same reason as `data-verbatim`: what sits
// in here is a wire word of no known length. A pill is `w-fit` at max-content
// and nowrap, so a role this build has never heard of would size the badge to
// its own width and push the role column past it - and the role column is
// `w-32` on both the members and the invitations table, which is the width the
// console has already decided is enough. 96px is one step under that `w-32`,
// so the chip stays inside the cell's `px-4`, and it is a real length rather
// than `max-w-full` because a percentage against an
// indefinite table column clamps nothing: the cap only holds the column down if
// the table can read it. The three roles the console offers are one short word
// and wrap nowhere, so this changes nothing for them.
//
// `wrap-anywhere` is what makes that cap bind, and it was missing.
// `shape="block"` brings `break-words` (`overflow-wrap: break-word`), which
// breaks a word once the line box is narrower than it but does *not* count
// that as a min-content break opportunity - and a badge is `w-fit`, so it
// sizes to min-content first and the line box never gets narrower than the
// word. Rendered against a wire role of `platform_owner_delegated`, the cap
// did nothing at all: the chip took its own ~185px and overran the column.
// `overflow-wrap: anywhere` is the value whose breaks do count towards
// min-content, so fit-content collapses to the 96px above and the word wraps
// inside it. Not `break-all`, which would break the three known roles
// mid-word as well.
export function RoleBadge({ role }: { role: Role }) {
  return (
    <Badge data-verbatim shape="block" variant="secondary" className="max-w-24 wrap-anywhere">
      {role}
    </Badge>
  )
}
