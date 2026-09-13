import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Copy, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager, type Member, type Role, type User } from '@/lib/api/types'
import { organisationKeys, membersQuery, MEMBER_PAGE_LIMIT } from '@/features/access/queries'
import { invitationKeys, invitationsQuery } from '@/features/access/invitations'
import { userQuery } from '@/features/account/queries'
import { ROLE_HELP, grantableRoles, toRole } from '@/features/access/roles'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ListSearch } from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MemberAvatar } from '@/features/access/components/MemberAvatar'
import { RoleBadge } from '@/features/access/components/RoleBadge'
import { ExpiresAt } from '@/features/access/components/ExpiresAt'

function inviteLink(token: string) {
  return `${window.location.origin}/invite/${token}`
}
function displayName(m: { first_name: string; last_name: string; email: string }) {
  return [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email
}
// Why a member's role/removal is locked for the current manager, or null if they
// may manage it. Conservative guards: an org must keep at least one owner, and
// only an owner can manage another owner.
function lockReason(target: Member, me: User | undefined, ownerCount: number): string | null {
  if (target.role === 'owner' && ownerCount <= 1)
    return 'an organisation must keep at least one owner.'
  if (target.role === 'owner' && me?.role !== 'owner')
    return 'only an owner can manage another owner.'
  return null
}

const inviteSchema = z.object({
  email: z.string().min(1, 'email is required').email('enter a valid email'),
  role: z.enum(['member', 'admin', 'owner']),
})
type InviteValues = z.infer<typeof inviteSchema>

// /access/users and /access/organisation both render this view; only the extra
// token card differs. They used to be indistinguishable on screen - same lead
// paragraph, no heading, and the breadcrumb as the sole clue to which of the two
// you were on - so each route now names itself.
export function View({
  extra,
  title = 'users',
  description = 'people in your organisation and their access.',
}: {
  extra?: ReactNode
  title?: string
  description?: string
} = {}) {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)

  const {
    data: membersPage,
    isLoading: membersLoading,
    isError: membersFailed,
  } = useQuery(membersQuery())
  const { data: invitationsPage, isError: invitationsFailed } = useQuery(invitationsQuery(manager))
  const members = membersPage?.items
  const invitations = invitationsPage?.items
  // The list is one page, so the headcount comes from the envelope's total
  // rather than from the slice - and when the slice is all we have, the section
  // says so instead of letting member 101 be unfindable in silence.
  const truncated = !!membersPage && membersPage.total > membersPage.items.length

  const [link, setLink] = useState('')
  const [query, setQuery] = useState('')
  // Promoting somebody to owner hands them the ability to remove everyone else,
  // this account included - as consequential as the removal that has always been
  // gated by a dialog, and it used to happen on a single click of a select. The
  // confirmation is opened by a value change rather than a trigger, which is
  // what ConfirmDialog's controlled mode is for.
  const [promotion, setPromotion] = useState<{ id: string; name: string } | null>(null)

  // Only the roles this account can hand out; see grantableRoles() for why an
  // admin must not be offered `owner`.
  const grantable = grantableRoles(me?.role)

  const inviteForm = useForm<InviteValues>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: '', role: 'member' },
    mode: 'onTouched',
  })

  const createInvite = useMutation({
    mutationFn: (values: InviteValues) =>
      api.invitations.create({
        email: values.email,
        role: values.role,
        team_id: null,
      }),
    onSuccess: (inv) => {
      setLink(inviteLink(inv.token))
      inviteForm.reset()
      queryClient.invalidateQueries({ queryKey: invitationKeys.all })
      toast.success('invitation created')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'invite failed'),
  })
  const revokeInvite = useMutation({
    mutationFn: (id: string) => api.invitations.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: invitationKeys.all })
      toast.success('invitation revoked')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'revoke failed'),
  })
  const changeRole = useMutation({
    mutationFn: (vars: { id: string; role: Role }) =>
      api.organisation.setMemberRole(vars.id, vars.role),
    onSuccess: () => {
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

  const ownerCount = (members ?? []).filter((m) => m.role === 'owner').length
  const q = query.trim().toLowerCase()
  const filtered = (members ?? []).filter(
    (m) => !q || displayName(m).toLowerCase().includes(q) || m.email.toLowerCase().includes(q),
  )

  return (
    <div className="space-y-6">
      <PageHeader title={title} description={description} />

      {manager && (
        <SettingsSection
          title="invite"
          description="invited people join this organisation when they open the link."
        >
          <Form {...inviteForm}>
            {/* items-end, so the button sits on the baseline of the controls
                rather than being pushed there with a hand-tuned mt-6. */}
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={inviteForm.handleSubmit((values) => createInvite.mutate(values))}
            >
              <FormField
                control={inviteForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem className="min-w-48 flex-1">
                    <FormLabel>email</FormLabel>
                    <FormControl>
                      <Input type="email" placeholder="person@example.com" {...field} />
                    </FormControl>
                    {/* Was a loose <p> beside an Input that carried neither
                        aria-invalid nor aria-describedby: the console's only
                        field error, and a screen reader heard none of it. */}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={inviteForm.control}
                name="role"
                render={({ field }) => (
                  <FormItem className="w-40">
                    <FormLabel>role</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent className="max-w-72">
                        {grantable.map((r) => (
                          <SelectItem key={r} value={r}>
                            <span className="flex flex-col items-start gap-0.5">
                              {r}
                              <span className="text-2xs text-muted-foreground">{ROLE_HELP[r]}</span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {/* The choice used to be three bare words with nothing in
                        the console saying what any of them granted. The sentence
                        is visible on each option, where the decision is actually
                        made, rather than as a line under the field: this row is
                        items-end, so a permanent second line under one control
                        would sink the email input and the button below the
                        select for good. The description stays for the screen
                        reader, which otherwise hears only the word. */}
                    <FormDescription className="sr-only">{ROLE_HELP[field.value]}</FormDescription>
                  </FormItem>
                )}
              />
              <Button type="submit" size="sm" disabled={createInvite.isPending}>
                {createInvite.isPending ? 'inviting…' : 'invite'}
              </Button>
            </form>
          </Form>
          {link && (
            <div className="mt-3 space-y-1.5">
              <Label htmlFor="invite_link">invite link</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="invite_link"
                  readOnly
                  value={link}
                  className="font-mono text-ui"
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(link, 'link copied')}
                >
                  <Copy aria-hidden />
                  copy
                </Button>
              </div>
              {/* A position, not an apology for a missing feature. konfig sends
                  no email by design: an SMTP configuration is a dependency, a
                  deliverability problem and a second thing to run, in exchange
                  for saving one paste. What makes the handoff safe is stated
                  here rather than left to be discovered - the link is a
                  credential, and an operator handing one over should know what
                  it can do. */}
              <p className="text-ui text-muted-foreground">
                konfig sends no email. the link <strong>is</strong> the invitation: hand it over
                yourself, on whatever you already trust. it works once, expires in seven days, and
                revoking it stops it immediately.
              </p>
            </div>
          )}
        </SettingsSection>
      )}

      <SettingsSection
        title="members"
        // Only claim a headcount once one is known: "0 people" while the request
        // is still out would read as an empty organisation. The number is the
        // envelope's total rather than the length of the page - a 250-person org
        // was being announced as "100 people" - and when the page is only part of
        // the org the section says so, because the search box below filters the
        // fetched slice and nothing else hinted that anyone was missing.
        description={
          membersPage
            ? `${membersPage.total} ${membersPage.total === 1 ? 'person' : 'people'} in your organisation.` +
              (truncated ? ` showing the first ${members?.length ?? MEMBER_PAGE_LIMIT}.` : '')
            : undefined
        }
      >
        {members && members.length > 0 && (
          <div className="max-w-xs">
            <ListSearch value={query} onChange={setQuery} placeholder="search members" />
          </div>
        )}

        {membersLoading ? (
          <ul className="divide-y divide-border">
            {Array.from({ length: 3 }).map((_, i) => (
              <li key={i} className="flex items-center gap-3 py-2.5">
                <Skeleton className="size-8 shrink-0 rounded-lg" />
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-48" />
                </div>
              </li>
            ))}
          </ul>
        ) : membersFailed ? (
          /* A failed fetch is not an empty org: "no members yet" would suggest
             access was lost rather than that the request never landed. */
          <p className="py-2 text-sm text-muted-foreground">
            could not load members. the request to the controlplane failed; reload to try again.
          </p>
        ) : !members || members.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no members yet.</p>
        ) : filtered.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no members match your search.</p>
        ) : (
          <ul className="divide-y divide-border">
            {filtered.map((m) => {
              const isSelf = m.user_id === me?.id
              const reason = manager && !isSelf ? lockReason(m, me, ownerCount) : null
              const editable = manager && !isSelf && !reason
              const nameOf = displayName(m)
              return (
                <li key={m.user_id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <MemberAvatar
                      firstName={m.first_name}
                      lastName={m.last_name}
                      email={m.email}
                      avatar={m.avatar}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{nameOf}</span>
                        {isSelf && <span className="text-ui text-muted-foreground">you</span>}
                      </div>
                      <div className="truncate text-ui text-muted-foreground">{m.email}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {editable ? (
                      <Select
                        value={m.role}
                        // Locked while a role write against *this* row is in
                        // flight: the select was live throughout, so a fast
                        // operator could queue two conflicting writes against the
                        // same row and the last one to land won. Scoped by the
                        // mutation's variables, because reading isPending alone
                        // greyed out the role control on every other row too.
                        disabled={changeRole.isPending && changeRole.variables?.id === m.user_id}
                        onValueChange={(v) => {
                          const role = toRole(v)
                          if (!role) return
                          if (role === 'owner') {
                            setPromotion({ id: m.user_id, name: nameOf })
                            return
                          }
                          changeRole.mutate({ id: m.user_id, role })
                        }}
                      >
                        <SelectTrigger className="h-8 w-28" aria-label={`role for ${nameOf}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="max-w-72">
                          {grantable.map((r) => (
                            <SelectItem key={r} value={r}>
                              <span className="flex flex-col items-start gap-0.5">
                                {r}
                                <span className="text-2xs text-muted-foreground">
                                  {ROLE_HELP[r]}
                                </span>
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : reason ? (
                      // The role control is gone as well as the remove button, so
                      // the badge carries the same explanation: otherwise the row
                      // just silently refuses to be edited.
                      <Tooltip>
                        <TooltipTrigger asChild>
                          {/* focus-ring rather than nothing: this span exists
                              only to give the tooltip something focusable, so
                              without it the row carries an invisible tab stop. */}
                          <span tabIndex={0} className="focus-ring rounded-sm">
                            <RoleBadge role={m.role} />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{reason}</TooltipContent>
                      </Tooltip>
                    ) : (
                      <RoleBadge role={m.role} explain />
                    )}
                    {editable ? (
                      <ConfirmDialog
                        title="remove member"
                        description={
                          <>
                            remove <strong>{nameOf}</strong> from the organisation? they lose access
                            to all of its agents and teams.
                          </>
                        }
                        confirmLabel="remove"
                        onConfirm={() => removeMember.mutateAsync(m.user_id)}
                        trigger={
                          <Button
                            variant="destructive"
                            size="icon-sm"
                            aria-label={`remove ${nameOf}`}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        }
                      />
                    ) : (
                      manager &&
                      !isSelf &&
                      reason && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            {/* The name lives on the wrapper, not on the Button
                                inside it: the Button is disabled and so cannot
                                take focus, which left this tab stop with no
                                accessible name at all - a screen-reader user
                                tabbing the row heard nothing and never learned
                                why removal was locked. */}
                            <span
                              tabIndex={0}
                              role="button"
                              aria-disabled="true"
                              aria-label={`remove ${nameOf} - ${reason}`}
                              className="focus-ring rounded-md"
                            >
                              <Button variant="destructive" size="icon-sm" disabled aria-hidden>
                                <Trash2 aria-hidden />
                              </Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>{reason}</TooltipContent>
                        </Tooltip>
                      )
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </SettingsSection>

      {manager && (invitationsFailed || (invitations && invitations.length > 0)) && (
        <SettingsSection
          title="pending invitations"
          description="links you have created that have not been accepted yet."
        >
          {/* Surfaced rather than hidden: an operator who has just created a link
              would otherwise read the missing section as "it was accepted". */}
          {invitationsFailed && (
            <p className="py-2 text-sm text-muted-foreground">
              could not load invitations. the request to the controlplane failed; reload to try
              again.
            </p>
          )}
          {invitations && invitations.length > 0 && (
            <ul className="divide-y divide-border">
              {invitations.map((inv) => {
                const expired = new Date(inv.expires_at) < new Date()
                return (
                  <li key={inv.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <MemberAvatar email={inv.email} />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{inv.email}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-muted-foreground">
                          <RoleBadge role={inv.role} explain />
                          {inv.team_name && <span>· {inv.team_name}</span>}
                          {expired ? (
                            <>
                              <Badge variant="error">expired</Badge>
                              {/* The row names its own next action: an expired
                                  link cannot be revived, so the only move left
                                  is to revoke it and issue a fresh one. */}
                              <span>· revoke and invite again</span>
                            </>
                          ) : (
                            // The shared component, so this date keeps the console's
                            // contract - <time dateTime>, a screen-reader copy of the
                            // instant, no tab stop. It was a focusable span whose only
                            // copy of the timestamp was on hover.
                            <ExpiresAt date={inv.expires_at} prefix="expires " />
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {/* Withheld once the link has expired: copy stayed live on
                          an expired row, so a manager could hand over a link that
                          is guaranteed to dead-end on the invite page. */}
                      {!expired && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`copy link for ${inv.email}`}
                          onClick={() => copyToClipboard(inviteLink(inv.token), 'link copied')}
                        >
                          copy link
                        </Button>
                      )}
                      <ConfirmDialog
                        title="revoke invitation"
                        description={
                          <>
                            revoke the invitation for <strong>{inv.email}</strong>? the existing
                            link will stop working immediately.
                          </>
                        }
                        confirmLabel="revoke"
                        onConfirm={() => revokeInvite.mutateAsync(inv.id)}
                        trigger={
                          <Button
                            variant="destructive"
                            size="sm"
                            aria-label={`revoke invitation for ${inv.email}`}
                          >
                            revoke
                          </Button>
                        }
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </SettingsSection>
      )}

      <ConfirmDialog
        open={!!promotion}
        onOpenChange={(open) => !open && setPromotion(null)}
        title="make owner"
        description={
          <>
            make <strong>{promotion?.name}</strong> an owner? owners can change anyone's role and
            remove any member, including you.
          </>
        }
        confirmLabel="make owner"
        // mutateAsync, not mutate: ConfirmDialog awaits whatever onConfirm
        // returns, and a bare mutate() returns undefined, so this dialog used to
        // dismiss instantly and never show the pending lock the page's other two
        // destructive flows get.
        onConfirm={() => promotion && changeRole.mutateAsync({ id: promotion.id, role: 'owner' })}
      />

      {extra}
    </div>
  )
}
