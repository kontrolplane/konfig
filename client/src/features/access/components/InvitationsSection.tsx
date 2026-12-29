import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Mail } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager } from '@/lib/api/types'
import {
  invitationKeys,
  invitationState,
  invitationsQuery,
  type InvitationState,
} from '@/features/access/invitations'
import { userQuery } from '@/features/account/queries'
import { inviteLink } from '@/features/access/roles'
import { copyToClipboard } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableHead, TableHeader, TableCell, TableRow } from '@/components/ui/table'
import { ListBody, RowFill } from '@/components/List'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { HintTooltip } from '@/components/HintTooltip'
import { MemberAvatar } from '@/features/access/components/MemberAvatar'
import { RoleBadge } from '@/features/access/components/RoleBadge'

const COLUMNS = 4

// The state column: the controlplane's reading of the row, plus the instant the
// link stops working for the two states where that is still news.
//
// The expiry is a date with the full instant on the hint rather than a
// DateTooltip, because relativeTime() (and so DateTooltip) can only phrase the
// past, and a live invitation's expiry is in the future.
function StateCell({ state, expiresAt }: { state: InvitationState; expiresAt: string }) {
  const parsed = new Date(expiresAt)
  const known = !Number.isNaN(parsed.getTime())
  const dated = known && (state.kind === 'pending' || state.kind === 'expired')

  return (
    // `max-w-32` matches this column's own `w-32` header, and it is a real
    // length rather than `max-w-full` because it is what the *table* reads: a
    // cell's min-content contribution is clamped by a definite max-width, and a
    // percentage against an indefinite column width is not definite, so
    // `max-w-full` here clamps nothing.
    //
    // What that fixes, seen in a 560px render: the `unknown` badge carries the
    // controlplane's own word, and `pending_domain_verification` as a nowrap
    // pill is ~260px of min-content. The state column claimed all of it, the
    // actions column overflowed past the card's right edge and was clipped by
    // its overflow-hidden, and the invitee column - RowFill's `w-full max-w-0`,
    // with nothing left to fill - collapsed to a single character: four rows
    // reading "p", "j", "b", "o" where an address should be.
    <div className="flex max-w-32 flex-col items-start gap-1">
      {/* data-verbatim because `unknown` renders the controlplane's own word,
          and a badge is one of index.css's lowercasing selectors. Our four
          known labels are written lowercase already, so this changes nothing
          for them.

          `shape="block"` for the same reason: the label is a wire word of no
          known length, and a pill is nowrap, centred and overflow-hidden - so
          once capped above it would have been cut off at both ends rather than
          wrapped (§3.2). The four known labels are single short words and wrap
          nowhere.

          `wrap-anywhere` is what makes the cap above actually bind, and it was
          missing: `shape="block"` brings `break-words`
          (`overflow-wrap: break-word`), which does *not* reduce an element's
          min-content width - it only breaks a word once the line box is
          narrower than it. A badge is `w-fit`, so it sizes itself to
          min-content first and the line box is never narrower than the word.
          Rendered, `pending_domain_verification` was a ~260px single-line chip
          overlapping the revoke button *at desktop width*, not just at 560.
          `overflow-wrap: anywhere` is the one value that does count its break
          opportunities towards min-content, so fit-content collapses to the
          `max-w-32` above and the word wraps inside it. Not `break-all`, which
          would break every label mid-word whether it needed it or not. */}
      <Badge data-verbatim shape="block" variant={state.variant} className="wrap-anywhere">
        {state.label}
      </Badge>
      {dated && (
        <HintTooltip hint={parsed.toLocaleString()} underline={false}>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {state.kind === 'expired' ? '' : 'expires '}
            {parsed.toLocaleDateString()}
          </span>
        </HintTooltip>
      )}
    </div>
  )
}

// Invitations this organisation has issued.
//
// Not titled "pending" any more, and the section no longer disappears when the
// list is empty. Both were the same mistake: the previous version rendered
// nothing at all unless there was at least one row, so "we have not asked yet",
// "you have issued none" and "the request failed" were one blank space on the
// page - and an operator who had just created a link read the missing section
// as the link having been accepted. The status column is what replaced the
// title's claim, because the title could only ever assert it.
export function InvitationsSection() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)
  const invitations = useQuery(invitationsQuery(manager))

  const revokeInvite = useMutation({
    mutationFn: (id: string) => api.invitations.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: invitationKeys.all })
      toast.success('invitation revoked')
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not revoke the invitation'),
  })

  // Listing invitations is manager-only at the controlplane
  // (handlers.ListInvitations), so for anyone else there is no section rather
  // than an empty one: an empty table would claim this organisation has issued
  // no invitations, which is not something a member was told.
  if (!manager) return null

  const rows = invitations.data ?? []

  return (
    <SettingsSection
      title="invitations"
      titleAs="h2"
      description="links you have created. a link works once, and stops working when it is accepted, revoked, or expires."
    >
      {/* The query container for the actions column's `@xl:flex-nowrap`. It
          wraps the table rather than living on an ancestor because the width
          that decides whether four columns fit is this table's own, and
          SettingsSection is shared by five pages. */}
      <div className="@container">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>invitee</TableHead>
              <TableHead className="w-28">role</TableHead>
              <TableHead className="w-32">state</TableHead>
              {/* The number here is a preference and nothing more. RowFill's
                `w-full` makes auto table layout give every *other* column its
                min-content, so this column is exactly as wide as this cell's
                min-content and no wider - proved by pushing this header to
                `w-56` (201.6px) and re-rendering pixel-identical. What sizes
                the column is the `@xl:flex-nowrap` below. `w-28` stays because
                it is the right hint for the empty and skeleton readings, where
                there is no cell content to measure. */}
              <TableHead className="w-28 text-right">
                <span className="sr-only">actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <ListBody
            state={invitations}
            rows={rows.length}
            colSpan={COLUMNS}
            subject="invitations"
            empty={{
              icon: Mail,
              title: 'no invitations outstanding',
              hint: 'invite somebody above and the link appears here until it is used, revoked or expires.',
            }}
          >
            {rows.map((inv) => {
              const state = invitationState(inv)
              return (
                <TableRow key={inv.id}>
                  <RowFill className="flex items-center gap-3">
                    <MemberAvatar email={inv.email} />
                    {/* Wrapped, not truncated. An address is the only thing on
                      this row that identifies who the link is for, there is no
                      tooltip and no full copy of it anywhere else on the page,
                      and at 560px `truncate` rendered
                      `jean-baptiste.grenouille-de-la-fon…` - a name the
                      operator cannot check the link against. `break-words`
                      rather than `break-all`: an address breaks at its hyphens,
                      so min-content stays the longest run and this column still
                      claims real width, where break-all would collapse it to
                      one character (§3.3). `whitespace-normal` because RowFill
                      wraps its children in `truncate`, and the `white-space:
                      nowrap` in that inherits.

                      `min-w-0` and not the `min-w-48` this started as, which
                      re-introduced the clipping it was meant to remove: a
                      RowFill cell is `w-full max-w-0`, so a definite max-width
                      clamps its intrinsic contribution to nothing and the
                      column is whatever is left over after the three fixed
                      ones. A `min-w-*` floor on the child therefore cannot
                      widen the column - it can only push the child past it,
                      into the `overflow-hidden` that RowFill's `truncate`
                      brings. At 560px this table's fixed columns leave the
                      invitee ~60px and the 173px floor rendered
                      `platform-…oncall@k`, cut mid-word with no ellipsis.
                      Without the floor the addresses wrap. */}
                    <div className="min-w-0 whitespace-normal">
                      {/* data-verbatim: an address is the invitee's, not ours. */}
                      <div data-verbatim className="text-sm font-medium break-words">
                        {inv.email}
                      </div>
                      {inv.team_name && (
                        <div data-verbatim className="text-ui break-words text-muted-foreground">
                          {inv.team_name}
                        </div>
                      )}
                    </div>
                  </RowFill>
                  {/* `min-w-24` is the floor the `w-24` header could not supply.
                    RoleBadge wraps an unknown wire role inside a 96px cap, and
                    a wrapping badge's min-content is one character - so with
                    nothing else in this column and RowFill's `w-full max-w-0`
                    sibling taking every spare pixel, auto table layout
                    collapsed the column to that: at 560px `admin` rendered as
                    five stacked letters and `platform_owner_delegated` as
                    twenty-four, one row ~800px tall (§3.3, the same shape as
                    the audit page). The members table never showed this
                    because its role column holds a `w-28` select on most rows,
                    which is a definite floor already. The floor goes on the
                    cell rather than on the badge because `w-24` on the badge
                    would stretch all three known roles to 96px pills.

                    `min-w-28` and not `min-w-24`, because the floor is a
                    border-box width and the cell's canonical `px-4` takes
                    28.8px of it: at `min-w-24` the chip had 57.6px to sit in,
                    `member` is 55px of badge, and the 2px of slack was not
                    enough - it rendered as "membe" over "r". `min-w-28` leaves
                    72px, so all three roles have ~16px of headroom, and the
                    header moves with it so the column the table is asked for
                    and the floor it is held to are the same number.
                    Not `min-w-32`, which this was. 115.2px is 43px more than
                    the widest role needs, and in a four-column table with one
                    unbounded column that 43px comes straight out of the
                    invitee address - §8.6's defensively-added floor squeezing
                    its neighbour. Seen once the actions column below stopped
                    stacking and claimed its own width: at a 1024px viewport
                    `katherine@kontrolplane.example` broke one character short,
                    "…exampl" over "e", and an address has no break opportunity
                    a browser will take (neither `@` nor `.` is one), so the
                    only cure is width. With the floor at `min-w-28` it is one
                    line again. */}
                  <TableCell className="min-w-28">
                    <RoleBadge role={inv.role} />
                  </TableCell>
                  <TableCell>
                    <StateCell state={state} expiresAt={inv.expires_at} />
                  </TableCell>
                  <TableCell className="text-right">
                    {/* The copy button is gone for anything but a live link, and
                      that is the point of the state mapping. A lapsed
                      invitation keeps `status = 'pending'` until something
                      touches the row (the controlplane only stamps `expired`
                      lazily), so this list used to offer "copy link" on a
                      credential that would be refused the moment it was used -
                      and the operator had already handed it over. */}
                    {/* `@xl:flex-nowrap`, and this is the one thing on this row
                      that decides the actions column's width.

                      Seen in a typical-content render at desktop width: "copy
                      link" and "revoke" stacked one above the other on every
                      live row, while ~740px of the invitee column two cells to
                      the left sat empty. Two controls of ours, wrapping, with
                      the room to not wrap sitting right there - and rows of
                      three visibly different heights because the `accepted`
                      row has no controls at all.

                      Why no width fixes it: RowFill is `w-full`, and auto
                      table layout answers a percentage that large by giving
                      every other column its *min-content*. So this column is
                      this cell's min-content, full stop. With `flex-wrap` that
                      is the wider single button (~118px with the cell's
                      `px-4`) at every width, which is why the stack was not a
                      narrow-width symptom at all. Outlining every th/td
                      measured 738/144/160/131, and pushing the header to
                      `w-56` (201.6px) re-rendered pixel-identical.
                      `flex-nowrap` makes min-content the two buttons on one
                      line instead, ~191px, and the table has to grant it. No
                      magic number, and it tracks the labels.

                      The gate is a *container* query and not `lg:`, which this
                      was first written as. Both branches are real: with the
                      floor unconditional, a card this table's four columns
                      cannot fit starves the invitee column to nothing - RowFill
                      absorbs the leftover and there is none - and at a 430px
                      table the addresses rendered one character per line, §3.3
                      exactly. But `lg:` cannot be checked here: the harness's
                      `width` narrows the container while the viewport - and so
                      every `lg:` - stays put (§2), so both the desktop and the
                      squeezed renders take the same branch and the fallback is
                      unverifiable. `@container` is measured against the thing
                      that actually varies. Rendered: ~920px (desktop) and
                      ~650px (a 1024 viewport) both hold the two controls on
                      one line, ~430px falls back to the stack with the
                      addresses still wrapping normally. */}
                    <div className="flex flex-wrap items-center justify-end gap-1 @xl:flex-nowrap">
                      {state.usable && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`copy the invite link for ${inv.email}`}
                          onClick={() => copyToClipboard(inviteLink(inv.token), 'link copied')}
                        >
                          copy link
                        </Button>
                      )}
                      {state.revocable && (
                        <ConfirmDialog
                          title="revoke invitation"
                          description={
                            <>
                              revoke the invitation for <strong data-verbatim>{inv.email}</strong>?
                              the existing link will stop working immediately.
                            </>
                          }
                          confirmLabel="revoke"
                          pendingLabel="revoking…"
                          onConfirm={() => revokeInvite.mutateAsync(inv.id)}
                          trigger={
                            <Button
                              variant="destructive"
                              size="sm"
                              aria-label={`revoke the invitation for ${inv.email}`}
                            >
                              revoke
                            </Button>
                          }
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </ListBody>
        </Table>
      </div>
    </SettingsSection>
  )
}
