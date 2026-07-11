import { useEffect, useRef, useState } from 'react'
import { Link, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight, Pencil, Search, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager, type Member, type Team } from '@/lib/api/types'
import { teamKeys, teamsQuery, teamMembersQuery, teamAgentsQuery } from '@/lib/queries/teams'
import { membersQuery } from '@/lib/queries/organisation'
import { userQuery } from '@/lib/queries/user'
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { MemberAvatar } from '@/components/MemberAvatar'

function displayName(m: { first_name: string; last_name: string; email: string }) {
  return [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email
}

// Inline single-field rename: a plain controlled input, not react-hook-form.
function RenameTeam({ team }: { team: Team }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(team.name)

  const rename = useMutation({
    mutationFn: () => api.teams.rename(team.id, name.trim()),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: teamKeys.all })
      toast.success('team renamed')
      setOpen(false)
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not rename team'),
  })

  const trimmed = name.trim()
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (rename.isPending) return
        if (o) setName(team.name)
        setOpen(o)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="rename team">
          <Pencil />
        </Button>
      </DialogTrigger>
      <DialogContent className="p-0 sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (trimmed && trimmed !== team.name) rename.mutate()
          }}
        >
          <DialogHeader className="px-6 pb-4 pt-6 text-left">
            <DialogTitle>rename team</DialogTitle>
            <DialogDescription className="mt-2 text-[13px]">
              give this team a new name.
            </DialogDescription>
          </DialogHeader>
          <div className="border-t border-border" />
          <div className="space-y-1.5 px-6 py-4">
            <Label htmlFor="rename_team">name</Label>
            <Input id="rename_team" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-border bg-muted/30 px-6 py-4 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm" disabled={rename.isPending}>
                cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              size="sm"
              disabled={!trimmed || trimmed === team.name || rename.isPending}
            >
              save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function TeamRow({
  team,
  members,
  manager,
  highlight = false,
}: {
  team: Team
  members: Member[]
  manager: boolean
  highlight?: boolean
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(highlight)
  const [addUser, setAddUser] = useState('')
  const ref = useRef<HTMLLIElement>(null)

  // Bring the deep-linked team into view once.
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ block: 'center' })
  }, [highlight])

  const { data: teamMembers, isLoading } = useQuery(teamMembersQuery(team.id, open))
  const { data: teamAgents } = useQuery(teamAgentsQuery(team.id, open))

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: teamKeys.members(team.id) })
    queryClient.invalidateQueries({ queryKey: teamKeys.all })
  }
  const add = useMutation({
    mutationFn: (userId: string) => api.teams.addMember(team.id, userId),
    onSuccess: () => {
      refresh()
      toast.success('member added')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not add member'),
  })
  const remove = useMutation({
    mutationFn: (userId: string) => api.teams.removeMember(team.id, userId),
    onSuccess: () => {
      refresh()
      toast.success('member removed')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not remove member'),
  })
  const del = useMutation({
    mutationFn: () => api.teams.remove(team.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: teamKeys.all })
      toast.success('team deleted')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete team'),
  })

  const memberIds = new Set((teamMembers ?? []).map((m) => m.user_id))
  const candidates = members.filter((m) => !memberIds.has(m.user_id))

  return (
    <li
      ref={ref}
      className={
        highlight
          ? 'rounded-md py-2.5 text-sm ring-2 ring-ring ring-offset-2 ring-offset-background'
          : 'py-2.5 text-sm'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-1.5 font-medium"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          {team.name}
          <span className="text-xs text-muted-foreground">({team.member_count})</span>
        </button>
        {manager && (
          <div className="flex items-center gap-0.5">
            <RenameTeam team={team} />
            <ConfirmDialog
              title="delete team"
              description={
                <>
                  delete the team <strong>{team.name}</strong>? this cannot be undone. members lose
                  access to its agents.
                </>
              }
              confirmLabel="delete"
              onConfirm={() => del.mutateAsync()}
              trigger={
                <Button variant="ghost" size="icon-sm" aria-label="delete team">
                  <Trash2 />
                </Button>
              }
            />
          </div>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-3 pl-5">
          <div className="space-y-1">
            <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              agents
            </div>
            {teamAgents && teamAgents.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {teamAgents.map((agent) => (
                  <Link
                    key={agent.id}
                    to="/agents/$agentId"
                    params={{ agentId: agent.id }}
                    className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium hover:bg-muted/70"
                  >
                    {agent.name}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">no agents in this team.</p>
            )}
          </div>
          <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            members
          </div>
          {isLoading ? (
            <p className="text-xs text-muted-foreground">loading…</p>
          ) : teamMembers && teamMembers.length > 0 ? (
            <ul className="divide-y">
              {teamMembers.map((m) => (
                <li key={m.user_id} className="flex items-center justify-between gap-2 py-1.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <MemberAvatar
                      firstName={m.first_name}
                      lastName={m.last_name}
                      email={m.email}
                      className="size-7"
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{displayName(m)}</div>
                      <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                    </div>
                  </div>
                  {manager && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(m.user_id)}
                    >
                      remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">no members.</p>
          )}
          {manager &&
            (candidates.length > 0 ? (
              <div className="flex items-center gap-2">
                <Select value={addUser} onValueChange={setAddUser}>
                  <SelectTrigger className="h-8 w-56">
                    <SelectValue placeholder="add member" />
                  </SelectTrigger>
                  <SelectContent>
                    {candidates.map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {m.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={!addUser || add.isPending}
                  onClick={() => {
                    add.mutate(addUser)
                    setAddUser('')
                  }}
                >
                  add
                </Button>
              </div>
            ) : (
              !isLoading && (
                <p className="text-xs text-muted-foreground">everyone is already on this team.</p>
              )
            ))}
        </div>
      )}
    </li>
  )
}

const createTeamSchema = z.object({ name: z.string().min(1, 'name is required') })
type CreateTeamValues = z.infer<typeof createTeamSchema>

export function View() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)

  const { data: members } = useQuery(membersQuery())
  const { data: teams, isLoading: teamsLoading } = useQuery(teamsQuery())

  // `?team=<id>` deep-link (from an agent's team badge) highlights that row.
  const { team: highlightTeam } = useSearch({ strict: false }) as { team?: string }

  const [query, setQuery] = useState('')
  const form = useForm<CreateTeamValues>({
    resolver: zodResolver(createTeamSchema),
    defaultValues: { name: '' },
    mode: 'onTouched',
  })
  const createTeam = useMutation({
    mutationFn: (values: CreateTeamValues) => api.teams.create(values.name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: teamKeys.all })
      form.reset()
      toast.success('team created')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not create team'),
  })

  const q = query.trim().toLowerCase()
  const filtered = (teams ?? []).filter((t) => !q || t.name.toLowerCase().includes(q))

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">
        teams group agents and the members who can see them.
      </p>

      <SettingsSection
        title="teams"
        description="agents belong to teams; members only see their teams' agents."
      >
        {manager && (
          <form
            className="mb-4 flex items-start gap-2"
            onSubmit={form.handleSubmit((values) => createTeam.mutate(values))}
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="team_name">new team</Label>
              <Input id="team_name" placeholder="team name" {...form.register('name')} />
              {form.formState.errors.name && (
                <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
              )}
            </div>
            <Button type="submit" size="sm" className="mt-6" disabled={createTeam.isPending}>
              create
            </Button>
          </form>
        )}

        {teams && teams.length > 0 && (
          <div className="relative mb-4 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search teams"
              className="h-8 pl-8"
            />
          </div>
        )}

        {teamsLoading ? (
          <ul className="divide-y">
            {Array.from({ length: 3 }).map((_, i) => (
              <li key={i} className="flex items-center gap-1.5 py-2.5">
                <Skeleton className="size-4 shrink-0 rounded" />
                <Skeleton className="h-4 w-40" />
              </li>
            ))}
          </ul>
        ) : !teams || teams.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no teams yet.</p>
        ) : filtered.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">no teams match your search.</p>
        ) : (
          <ul className="divide-y">
            {filtered.map((t) => (
              <TeamRow
                key={t.id}
                team={t}
                members={members ?? []}
                manager={manager}
                highlight={t.id === highlightTeam}
              />
            ))}
          </ul>
        )}
      </SettingsSection>
    </div>
  )
}
