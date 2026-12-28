import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trash2, Users } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager, type Member, type Role } from '@/lib/api/types'
import { organisationKeys, membersQuery } from '@/features/access/queries'
import { userQuery } from '@/features/account/queries'
import {
  ROLES,
  changeCopy,
  displayName,
  lockReason,
  needsConfirming,
  toRole,
  type PendingRoleChange,
} from '@/features/access/roles'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Table, TableHead, TableHeader, TableCell, TableRow } from '@/components/ui/table'
import { ListBody, ListSearch, RowFill } from '@/components/List'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { HintTooltip } from '@/components/HintTooltip'
import { MemberAvatar } from '@/features/access/components/MemberAvatar'
import { RoleBadge } from '@/features/access/components/RoleBadge'

const COLUMNS = 3

// One empty list for every render without data, so the memos below keyed on
// it do not see a fresh `[]` each time and recompute.
const NO_MEMBERS: Member[] = []

// The confirmation a role change across `owner` goes through.
//
// A component rather than a ConfirmDialog mounted always with
// `open={!!pendingChange}`: that version reached the person's name through an
// optional chain, and it renders one frame with the change already cleared as
// Radix closes - so the last thing the operator saw was "make  an owner?", the
// name gone from the question they had just answered. Mounting on the change
// makes the name non-optional and deletes three optional chains with it.
function RoleChangeDialog({
  change,
  onClose,
  onConfirm,
}: {
  change: PendingRoleChange
  onClose: () => void
  onConfirm: () => Promise<unknown>
}) {
  const copy = changeCopy(change)

  return (
    // Opened by a value change rather than by a trigger, which is what
    // ConfirmDialog's controlled mode is for. mutateAsync rather than mutate:
    // the dialog then shows the write in flight, stays open with the
    // controlplane's own refusal if it is refused, and closes itself on
    // success - which is also what clears the caller's state.
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={copy.title}
      description={
        change.to === 'owner' ? (
          <>
            make <strong data-verbatim>{change.name}</strong> an owner? {copy.consequence}
          </>
        ) : (
          <>
            change <strong data-verbatim>{change.name}</strong> from owner to {change.to}?{' '}
            {copy.consequence}
          </>
        )
      }
      confirmLabel={copy.confirmLabel}
      pendingLabel="saving…"
      onConfirm={onConfirm}
    />
  )
}

// One member's row, memoised.
//
// The search box re-renders this section on every keystroke, and each row
// carries a Radix Select and a ConfirmDialog, so re-rendering a hundred of them
// to filter a list of names is the work a keystroke was waiting on. Every prop
// here is either a primitive, a member object TanStack's structural sharing
// keeps identical across refetches, or a callback the section holds stable - so
// a row re-renders only when its own member, its lock, or the in-flight write
// changes, and a keystroke costs the rows it adds or drops.
const MemberRow = memo(function MemberRow({
  m,
  nameOf,
  isSelf,
  reason,
  editable,
  writing,
  busy,
  onRoleChange,
  onRemove,
}: {
  m: Member
  nameOf: string
  isSelf: boolean
  reason: string | null
  editable: boolean
  // A role write is in flight somewhere in the table.
  writing: boolean
  // ...and it is this row's.
  busy: boolean
  onRoleChange: (m: Member, nameOf: string, value: string) => void
  onRemove: (id: string) => Promise<unknown>
}) {
  return (
    <TableRow>
      <RowFill className="flex items-center gap-3">
        <MemberAvatar
          firstName={m.first_name}
          lastName={m.last_name}
          email={m.email}
          avatar={m.avatar}
        />
        {/* data-verbatim travels with the value rather than with the
            selector it happens to sit under today. A name off the JWT
            and an address off the API are the motivating case
            index.css names by name ("Levi van Noort" became "levi van
            noort"), and this is the page where getting a colleague's
            name wrong sits next to the control that revokes their
            access. */}
        {/* Wrapped, not truncated. A name and an address are what
            this row is *for* - they are the only way to tell which
            colleague the role select and the remove button act on -
            and neither has a tooltip or a second copy anywhere on the
            page. At 560px `truncate` gave
            `Bartholomew Abernathy-Feathe…` over
            `platform-infrastructure-leads@ko…`, next to a control
            that removes them from the organisation.

            `break-words` and not `break-all`: both values break at
            their hyphens and spaces, so min-content stays the longest
            run and this column keeps claiming real width, where
            break-all would tell the table a ~6px column is
            acceptable and collapse it (§3.3). `whitespace-normal`
            because RowFill wraps its children in `truncate` and the
            `white-space: nowrap` in that inherits.

            `min-w-0` and not a `min-w-48` floor. A RowFill cell is
            `w-full max-w-0`: the definite max-width clamps the
            cell's intrinsic contribution, so this column is the
            leftover after `role` and the actions column and a floor
            on the child cannot widen it - it can only push the child
            out of RowFill's `truncate`, which is overflow-hidden.
            This table has only 43px of actions beside the role
            select, so 560px leaves enough that the floor did no harm
            here; it did visible harm on the invitations table, which
            has three fixed columns, and the reasoning is the same on
            both. Wrapping with no floor is what the column wants. */}
        <div className="min-w-0 whitespace-normal">
          <div className="flex items-center gap-2">
            <span data-verbatim className="min-w-0 text-sm font-medium break-words">
              {nameOf}
            </span>
            {isSelf && <span className="shrink-0 text-ui text-muted-foreground">you</span>}
          </div>
          <div data-verbatim className="text-ui break-words text-muted-foreground">
            {m.email}
          </div>
        </div>
      </RowFill>
      {/* `min-w-32`, matching the header, and it is load-bearing for
          exactly one reading of this table: the one where nothing in
          this column is editable.

          RowFill is `w-full`, and auto table layout answers a
          percentage that large by giving every *other* column its
          min-content. RoleBadge is `shape="block"`, which brings
          `wrap-anywhere`, so its min-content is about one character.
          On a manager's reading that is harmless - most rows hold the
          `h-8 w-28` select, a definite 100.8px that floors the
          column for all of them - which is why this had no floor and
          looked fine.

          Rendered as a plain member, where `editable` is false on
          every row and the select never appears: the column
          collapsed to a single character and `owner` came out as
          "o/w/n/e/r" down five lines, `member` down six, every row
          ~130px tall instead of ~70. Plain desktop width, seven
          ordinary people, no long value anywhere on the page.

          The floor goes on the cell, not on the badge: `w-32` on the
          badge would stretch all three known roles into 115px pills.
          115.2px leaves 86.4px inside the cell's `px-4`, and the
          widest role we issue is 55px of badge, so it is a floor
          rather than a squeeze (§8.6) - and it sits under the 129.6px
          the select already forces, so the manager reading is
          unchanged, confirmed by re-render. */}
      <TableCell className="min-w-32">
        {editable ? (
          <Select
            value={m.role}
            // Locked while a role write is in flight: the select was
            // live throughout, so a fast operator could queue two
            // conflicting writes against the same row and the last
            // one to land won.
            disabled={writing}
            onValueChange={(value) => onRoleChange(m, nameOf, value)}
          >
            {/* Names whose role it sets. A column of unlabelled
                selects is a screen reader reading "combobox, owner"
                twelve times with no way to tell the rows apart.

                aria-busy belongs here and not on <Select>: Select is
                SelectPrimitive.Root, which renders no element of its
                own, so the attribute was dropped without a word - the
                §7 pair looked present in the source and was not in
                the document. Narrowed to the row being written,
                because `disabled` is deliberately fleet-wide (one
                in-flight write locks every select) and every row
                announcing itself busy would say eleven rows are being
                changed when one is. */}
            <SelectTrigger className="h-8 w-28" aria-label={`role for ${nameOf}`} aria-busy={busy}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : reason ? (
          // The badge carries the explanation for the whole row,
          // because the row has no controls left to explain
          // themselves. The rejected version rendered a disabled
          // remove button beside it wrapped in a focusable <span>:
          // two tab stops, one of them with no role and no name, and
          // a tooltip that said nothing at all to anyone who had
          // turned tooltips off. HintTooltip is a real button and
          // renders its hint sr-only as well.
          <HintTooltip hint={reason} underline={false}>
            <RoleBadge role={m.role} />
          </HintTooltip>
        ) : (
          <RoleBadge role={m.role} />
        )}
      </TableCell>
      <TableCell className="text-right">
        {editable && (
          <ConfirmDialog
            title="remove member"
            description={
              <>
                remove <strong data-verbatim>{nameOf}</strong> from the organisation? they lose
                access to all of its agents and teams.
              </>
            }
            confirmLabel="remove"
            pendingLabel="removing…"
            onConfirm={() => onRemove(m.user_id)}
            trigger={
              <Button variant="destructive" size="icon-sm" aria-label={`remove ${nameOf}`}>
                <Trash2 aria-hidden />
              </Button>
            }
          />
        )}
      </TableCell>
    </TableRow>
  )
})

export function MembersSection() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)
  const members = useQuery(membersQuery())

  const [query, setQuery] = useState('')
  const [pendingChange, setPendingChange] = useState<PendingRoleChange | null>(null)

  const changeRole = useMutation({
    mutationFn: (vars: { id: string; role: Role }) =>
      api.organisation.setMemberRole(vars.id, vars.role),
    onSuccess: () => {
      // By prefix, through the factory. The select reads its value straight off
      // the invalidated list rather than off local state, which is what keeps a
      // refused change from repainting the row: a row that already says "admin"
      // when the controlplane refused the demotion is a lie about who has
      // access, and there is no honest rollback for it.
      queryClient.invalidateQueries({ queryKey: organisationKeys.members })
      toast.success('role updated')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not update role'),
  })
  const removeMember = useMutation({
    mutationFn: (id: string) => api.organisation.removeMember(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: organisationKeys.members })
      toast.success('member removed')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not remove member'),
  })

  const all = members.data ?? NO_MEMBERS
  // Derived once per answer rather than once per render. The section renders
  // on every keystroke in the search box, and before this each one re-counted
  // the owners and re-lowercased every name and address it was filtering.
  const ownerCount = useMemo(() => all.filter((m) => m.role === 'owner').length, [all])
  const index = useMemo(
    () =>
      all.map((m) => {
        const name = displayName(m)
        return { m, name, nameKey: name.toLowerCase(), emailKey: m.email.toLowerCase() }
      }),
    [all],
  )

  // The box reads the live value and the list reads a deferred one, so typing
  // stays at keyboard speed and the rows catch up in a render React can
  // interrupt. `filtered` and the row count read the same deferred value as the
  // rows, so the empty-search sentence never disagrees with what is shown.
  const deferredQuery = useDeferredValue(query)
  const q = deferredQuery.trim().toLowerCase()
  const shown = useMemo(
    () => (q ? index.filter((e) => e.nameKey.includes(q) || e.emailKey.includes(q)) : index),
    [index, q],
  )

  // Stable for the memoised rows: `mutate` and `mutateAsync` are stable across
  // renders in v5, and the state setter always is.
  const { mutate: writeRole } = changeRole
  const onRoleChange = useCallback(
    (m: Member, nameOf: string, value: string) => {
      const role = toRole(value)
      if (!role || role === m.role) return
      const change = { id: m.user_id, name: nameOf, from: m.role, to: role }
      if (needsConfirming(change)) {
        setPendingChange(change)
        return
      }
      writeRole({ id: m.user_id, role })
    },
    [writeRole],
  )
  const onRemove = removeMember.mutateAsync
  const writingId = changeRole.isPending ? changeRole.variables?.id : undefined

  return (
    <SettingsSection
      title="members"
      // h2 under the page's h1 (see AgentTokenSection).
      titleAs="h2"
      // Only claim a headcount once there is one to claim. `members.data` alone
      // was the wrong test twice over: an empty array is truthy, so a loaded
      // empty list said "0 people in your organisation" - a number over the top
      // of the first-run panel, which is the same over-claiming the panel is
      // there to avoid - and the sentence is redundant with the panel anyway.
      description={
        all.length > 0
          ? `${all.length} ${all.length === 1 ? 'person' : 'people'} in your organisation.`
          : undefined
      }
    >
      {/* `|| query.trim() !== ''` so the box does not vanish out from under an
          active search: a poll that empties the list would otherwise leave "no
          members match your search" on screen with nothing to clear. The live
          value rather than the deferred one, so the box never blinks out for
          the render the deferred value is behind. */}
      {(all.length > 0 || query.trim() !== '') && (
        <div className="max-w-xs">
          <ListSearch value={query} onChange={setQuery} placeholder="search members" />
        </div>
      )}

      {/* A table through ListBody rather than a <ul> with four hand-written
          branches above it. The <ul> version read `isLoading` (v5's
          `isPending && isFetching`, so false on a first load with placeholder
          data) and had no empty state at all: a fresh organisation and a failed
          fetch both fell through to the same "no members yet" line, which tells
          an owner their org is empty when the truth is that nobody asked.
          ListBody owns the order, the aria-busy and the single skeleton
          announcement, so none of that can be got wrong here again. */}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>member</TableHead>
            <TableHead className="w-32">role</TableHead>
            <TableHead className="w-12 text-right">
              <span className="sr-only">actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <ListBody
          state={members}
          rows={shown.length}
          filtered={q !== ''}
          colSpan={COLUMNS}
          subject="members"
          empty={{
            icon: Users,
            title: 'no members yet',
            hint: 'people appear here once they open an invitation link. create one above.',
          }}
        >
          {shown.map(({ m, name }) => {
            const isSelf = m.user_id === me?.id
            const reason = manager && !isSelf ? lockReason(m, me, ownerCount) : null
            return (
              <MemberRow
                key={m.user_id}
                m={m}
                nameOf={name}
                isSelf={isSelf}
                reason={reason}
                editable={manager && !isSelf && !reason}
                writing={changeRole.isPending}
                busy={writingId === m.user_id}
                onRoleChange={onRoleChange}
                onRemove={onRemove}
              />
            )
          })}
        </ListBody>
      </Table>

      {pendingChange && (
        <RoleChangeDialog
          change={pendingChange}
          onClose={() => setPendingChange(null)}
          onConfirm={() => changeRole.mutateAsync({ id: pendingChange.id, role: pendingChange.to })}
        />
      )}
    </SettingsSection>
  )
}
