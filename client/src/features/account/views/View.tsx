import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Check } from 'lucide-react'
import { api } from '@/lib/api'
import type { User } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { userQuery, userKeys } from '@/features/account/queries'
import { fileToAvatarDataUrl, readableTextColor } from '@/lib/image'
import { cn } from '@/lib/utils'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { RoleBadge } from '@/features/access/components/RoleBadge'
import { SettingsSection } from '@/components/SettingsSection'

const profileSchema = z.object({
  first_name: z.string(),
  last_name: z.string(),
})
type ProfileValues = z.infer<typeof profileSchema>

// These hex values are the choice itself (the operator is picking the literal
// colour behind their initials), so they are inline rather than themed tokens.
const BACKGROUNDS = [
  { value: '#000000', label: 'black' },
  { value: '#ffffff', label: 'white' },
] as const

export function View() {
  const { account, refresh } = useAuth()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)

  const { data: user, isPending, isError } = useQuery(userQuery())

  const form = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: { first_name: '', last_name: '' },
    mode: 'onTouched',
  })
  const [color, setColor] = useState('')
  useEffect(() => {
    if (user) {
      form.reset({ first_name: user.first_name, last_name: user.last_name })
      setColor(user.avatar_color)
    }
    // form is a stable RHF instance; only resync when the loaded user changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  // Both mutations PATCH /user; the server re-mints the auth cookie, so refresh()
  // picks up name changes immediately in the sidebar.
  const onSaved = (updated: User) => {
    queryClient.setQueryData(userKeys.current, updated)
    refresh()
  }
  const updateProfile = useMutation({
    mutationFn: (params: ProfileValues) => api.user.update(params),
    onSuccess: onSaved,
  })
  const updateAvatar = useMutation({
    mutationFn: (avatar: string) => api.user.update({ avatar }),
    onSuccess: onSaved,
  })
  const updateColor = useMutation({
    mutationFn: (avatar_color: string) => api.user.update({ avatar_color }),
    onSuccess: onSaved,
  })

  async function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (!file) return
    try {
      updateAvatar.mutate(await fileToAvatarDataUrl(file))
    } catch {
      // unreadable image; ignore (input is already restricted to image/*)
    }
  }

  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  const initials = (
    fullName
      ? fullName
          .split(/\s+/)
          .map((p) => p[0])
          .join('')
      : (user?.email ?? account?.email ?? '?').slice(0, 2)
  )
    .slice(0, 2)
    .toUpperCase()
  const memberSince = user ? new Date(user.created_at).toLocaleDateString() : ''
  // Both picture mutations write the same avatar, so one line reports whichever
  // failed: a silently unchanged swatch reads as the console ignoring the click.
  const pictureError = updateAvatar.error ?? updateColor.error
  const role = user?.role ?? account?.role

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">your profile and identity details.</p>

      <SettingsSection
        title="picture"
        description="upload a square image, or pick a black or white background for your initials."
      >
        <div className="flex flex-wrap items-center gap-5">
          <Avatar
            className="size-20 shrink-0 rounded-lg"
            style={color ? { backgroundColor: color } : undefined}
          >
            <AvatarImage src={user?.avatar || undefined} alt="" />
            <AvatarFallback
              className={cn('rounded-lg text-lg', color && 'border border-border')}
              style={
                color ? { backgroundColor: color, color: readableTextColor(color) } : undefined
              }
            >
              {initials}
            </AvatarFallback>
          </Avatar>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onPickFile}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={updateAvatar.isPending}
                onClick={() => fileInput.current?.click()}
              >
                change<span className="sr-only"> picture</span>
              </Button>
              {user?.avatar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={updateAvatar.isPending}
                  onClick={() => updateAvatar.mutate('')}
                >
                  remove<span className="sr-only"> picture</span>
                </Button>
              )}
            </div>

            <div className="space-y-2">
              <span id="avatar-background" className="block text-xs text-muted-foreground">
                background
              </span>
              <div
                role="group"
                aria-labelledby="avatar-background"
                className="flex flex-wrap items-center gap-2"
              >
                {BACKGROUNDS.map(({ value, label }) => {
                  const selected = color === value
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-label={label}
                      aria-pressed={selected}
                      disabled={updateColor.isPending}
                      onClick={() => {
                        setColor(value)
                        updateColor.mutate(value)
                      }}
                      style={{ backgroundColor: value, color: readableTextColor(value) }}
                      className={cn(
                        'flex size-7 items-center justify-center rounded-full border border-border outline-none ring-offset-2 ring-offset-background transition-all focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
                        selected && 'ring-2 ring-ring',
                      )}
                    >
                      {/* A colour swatch cannot signal "chosen" with colour, so the
                          tick carries the state for anyone not seeing the ring. */}
                      {selected && <Check aria-hidden className="size-3.5" />}
                    </button>
                  )
                })}
                {color && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-1"
                    disabled={updateColor.isPending}
                    onClick={() => {
                      setColor('')
                      updateColor.mutate('')
                    }}
                  >
                    reset<span className="sr-only"> background</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>

        {pictureError && (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {pictureError instanceof Error ? pictureError.message : 'could not update your picture'}
          </p>
        )}
      </SettingsSection>

      <form onSubmit={form.handleSubmit((values) => updateProfile.mutate(values))}>
        <SettingsSection
          title="profile"
          description="your name as it appears across konfig."
          footer={
            <Button
              type="submit"
              size="sm"
              className="h-9 text-[13px]"
              disabled={updateProfile.isPending}
            >
              update
            </Button>
          }
        >
          {updateProfile.isError && (
            <p
              role="alert"
              className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {updateProfile.error instanceof Error ? updateProfile.error.message : 'update failed'}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="first_name">first name</Label>
              <Input id="first_name" {...form.register('first_name')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="last_name">last name</Label>
              <Input id="last_name" {...form.register('last_name')} />
            </div>
          </div>
        </SettingsSection>
      </form>

      <SettingsSection title="details" description="read-only details from your github identity.">
        {/* A failed fetch is not a blank identity: without this the rows below
            would read as though github returned nothing for this account. */}
        {isError && (
          <p className="mb-4 text-sm text-muted-foreground">
            could not load your details. the request to the controlplane failed; reload to try
            again.
          </p>
        )}
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">email</dt>
            <dd className="min-w-0 truncate">{user?.email ?? account?.email}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">organisation</dt>
            <dd className="min-w-0 truncate font-mono text-xs">{account?.organisation_id}</dd>
          </div>
          {role && (
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">role</dt>
              <dd>
                <RoleBadge role={role} />
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">provider</dt>
            <dd>{isPending ? <Skeleton className="h-4 w-16" /> : user?.provider}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">member since</dt>
            <dd>
              {isPending ? (
                <Skeleton className="h-4 w-24" />
              ) : (
                user && <time dateTime={user.created_at}>{memberSince}</time>
              )}
            </dd>
          </div>
        </dl>
      </SettingsSection>
    </div>
  )
}
