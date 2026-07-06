import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Copy, Search, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager, type Member, type Role, type User } from '@/lib/api/types'
import { teamKeys, teamsQuery } from '@/lib/queries/teams'
import { organisationKeys, membersQuery, agentTokenQuery } from '@/lib/queries/organisation'
import { invitationKeys, invitationsQuery } from '@/lib/queries/invitations'
import { userQuery } from '@/lib/queries/user'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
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
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MemberAvatar } from '@/components/MemberAvatar'
import { RoleBadge } from '@/components/RoleBadge'

const ROLES: Role[] = ['member', 'admin', 'owner']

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
  team_id: z.string(),
})
type InviteValues = z.infer<typeof inviteSchema>

export function View() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)

  const { data: members, isLoading: membersLoading } = useQuery(membersQuery())
  const { data: teams } = useQuery(teamsQuery())
  const { data: invitations } = useQuery(invitationsQuery(manager))
  const { data: agentToken } = useQuery(agentTokenQuery())

  const [link, setLink] = useState('')
  const [query, setQuery] = useState('')

  const inviteForm = useForm<InviteValues>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: '', role: 'member', team_id: '' },
    mode: 'onTouched',
  })

  const createInvite = useMutation({
    mutationFn: (values: InviteValues) =>
      api.invitations.create({
        email: values.email,
        role: values.role,
        team_id: values.team_id || null,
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
      queryClient.invalidateQueries({ queryKey: teamKeys.all })
      toast.success('member removed')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not remove member'),
  })

  const regenerateToken = useMutation({
    mutationFn: () => api.organisation.regenerateAgentToken(),
    onSuccess: (r) => {
      queryClient.setQueryData(organisationKeys.agentToken, r.agent_token)
      toast.success('agent token regenerated')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not regenerate token'),
  })

  const ownerCount = (members ?? []).filter((m) => m.role === 'owner').length
  const q = query.trim().toLowerCase()
  const filtered = (members ?? []).filter(
    (m) => !q || displayName(m).toLowerCase().includes(q) || m.email.toLowerCase().includes(q),
  )

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">
        people in your organisation and their access.
      </p>

      {manager && (
        <SettingsSection
          title="invite"
          description="invited people join this organisation when they open the link."
        >
          <form
            className="flex flex-wrap items-start gap-2"
            onSubmit={inviteForm.handleSubmit((values) => createInvite.mutate(values))}
          >
            <div className="min-w-[180px] flex-1 space-y-1.5">
              <Label htmlFor="invite_email">email</Label>
              <Input
                id="invite_email"
                type="email"
                placeholder="person@example.com"
                {...inviteForm.register('email')}
              />
              {inviteForm.formState.errors.email && (
                <p className="text-xs text-destructive">
                  {inviteForm.formState.errors.email.message}
                </p>
              )}
            </div>
            <div className="w-32 space-y-1.5">
              <Label htmlFor="invite_role">role</Label>
              <Controller
                control={inviteForm.control}
                name="role"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="invite_role" className="w-full">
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
                )}
              />
            </div>
            <div className="w-40 space-y-1.5">
              <Label htmlFor="invite_team">team</Label>
              <Controller
                control={inviteForm.control}
                name="team_id"
                render={({ field }) => (
                  <Select
                    value={field.value || 'none'}
                    onValueChange={(v) => field.onChange(v === 'none' ? '' : v)}
                  >
                    <SelectTrigger id="invite_team" className="w-full">
                      <SelectValue placeholder="team (optional)" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">no team</SelectItem>
                      {teams?.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
            <Button type="submit" className="mt-6" disabled={createInvite.isPending}>
              invite
            </Button>
          </form>
          {link && (
            <div className="mt-3 space-y-1.5">
              <Label>invite link</Label>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={link}
                  className="font-mono text-xs"
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(link, 'link copied')}
                >
                  <Copy />
                  copy
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                there is no email delivery: share this link with the invitee directly.
              </p>
            </div>
          )}
        </SettingsSection>
      )}

      <SettingsSection
        title="members"
        description={`${members?.length ?? 0} ${(members?.length ?? 0) === 1 ? 'person' : 'people'} in your organisation.`}
      >
        {members && members.length > 0 && (
          <div className="relative mb-4 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search members"
              className="h-8 pl-8"
            />
          </div>
        )}

        {membersLoading ? (
          <ul className="divide-y">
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
        ) : !members || members.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no members yet.</p>
        ) : filtered.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no members match your search.</p>
        ) : (
          <ul className="divide-y">
            {filtered.map((m) => {
              const isSelf = m.user_id === me?.id
              const reason = manager && !isSelf ? lockReason(m, me, ownerCount) : null
              const editable = manager && !isSelf && !reason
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
                        <span className="truncate text-sm font-medium">{displayName(m)}</span>
                        {isSelf && <span className="text-xs text-muted-foreground">you</span>}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {editable ? (
                      <Select
                        value={m.role}
                        onValueChange={(v) => changeRole.mutate({ id: m.user_id, role: v as Role })}
                      >
                        <SelectTrigger className="h-8 w-28">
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
                    ) : (
                      <RoleBadge role={m.role} />
                    )}
                    {editable ? (
                      <ConfirmDialog
                        title="remove member"
                        description={
                          <>
                            remove <strong>{displayName(m)}</strong> from the organisation? they
                            lose access to all of its agents and teams.
                          </>
                        }
                        confirmLabel="remove"
                        onConfirm={() => removeMember.mutateAsync(m.user_id)}
                        trigger={
                          <Button variant="ghost" size="icon-sm" aria-label="remove member">
                            <Trash2 />
                          </Button>
                        }
                      />
                    ) : (
                      manager &&
                      !isSelf &&
                      reason && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span tabIndex={0}>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="remove member"
                                disabled
                              >
                                <Trash2 />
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

      <SettingsSection
        title="agent enrolment token"
        description="set this as an agent's AGENT_TOKEN to enrol it in this organisation."
      >
        <div className="space-y-1.5">
          <Label>token</Label>
          <div className="flex items-center gap-2">
            <Input
              readOnly
              value={agentToken ?? ''}
              className="font-mono text-xs"
              onFocus={(e) => e.target.select()}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!agentToken}
              onClick={() => copyToClipboard(agentToken ?? '', 'token copied')}
            >
              <Copy />
              copy
            </Button>
            {manager && (
              <ConfirmDialog
                title="regenerate agent token"
                description="regenerate the enrolment token? the old token stops working immediately; already-enrolled agents keep their organisation."
                confirmLabel="regenerate"
                onConfirm={() => regenerateToken.mutateAsync()}
                trigger={
                  <Button type="button" size="sm" variant="outline">
                    regenerate
                  </Button>
                }
              />
            )}
          </div>
        </div>
      </SettingsSection>

      {manager && invitations && invitations.length > 0 && (
        <SettingsSection
          title="pending invitations"
          description="links you have created that have not been accepted yet."
        >
          <ul className="divide-y">
            {invitations.map((inv) => {
              const expired = new Date(inv.expires_at) < new Date()
              return (
                <li key={inv.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <MemberAvatar email={inv.email} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{inv.email}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <RoleBadge role={inv.role} />
                        {inv.team_name && <span>· {inv.team_name}</span>}
                        {expired ? (
                          <Badge variant="error">expired</Badge>
                        ) : (
                          <span title={new Date(inv.expires_at).toString()}>
                            expires {new Date(inv.expires_at).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => copyToClipboard(inviteLink(inv.token), 'link copied')}
                    >
                      copy link
                    </Button>
                    <ConfirmDialog
                      title="revoke invitation"
                      description={
                        <>
                          revoke the invitation for <strong>{inv.email}</strong>? the existing link
                          will stop working immediately.
                        </>
                      }
                      confirmLabel="revoke"
                      onConfirm={() => revokeInvite.mutateAsync(inv.id)}
                      trigger={
                        <Button variant="ghost" size="sm">
                          revoke
                        </Button>
                      }
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        </SettingsSection>
      )}
    </div>
  )
}
