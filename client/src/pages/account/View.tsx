import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { api } from '@/lib/api'
import type { User } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { userQuery, userKeys } from '@/lib/queries/user'
import { fileToAvatarDataUrl, readableTextColor } from '@/lib/image'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsSection } from '@/components/SettingsSection'

const profileSchema = z.object({
  first_name: z.string(),
  last_name: z.string(),
})
type ProfileValues = z.infer<typeof profileSchema>

export function View() {
  const { account, refresh } = useAuth()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)

  const { data: user } = useQuery(userQuery())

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

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">your profile and identity details.</p>

      <SettingsSection
        title="picture"
        description="upload a square image, or pick a black or white background for your initials."
      >
        <div className="flex items-center gap-5">
          <Avatar
            className="size-20 shrink-0 rounded-lg"
            style={color ? { backgroundColor: color } : undefined}
          >
            <AvatarImage src={user?.avatar || undefined} alt="" />
            <AvatarFallback
              className={`rounded-lg text-lg${color ? ' border border-border' : ''}`}
              style={color ? { backgroundColor: color, color: readableTextColor(color) } : undefined}
            >
              {initials}
            </AvatarFallback>
          </Avatar>

          <div className="space-y-4">
            <div className="flex items-center gap-2">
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
                change
              </Button>
              {user?.avatar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={updateAvatar.isPending}
                  onClick={() => updateAvatar.mutate('')}
                >
                  remove
                </Button>
              )}
            </div>

            <div className="space-y-2">
              <span className="block text-xs text-muted-foreground">background</span>
              <div className="flex items-center gap-2">
                {(['#000000', '#ffffff'] as const).map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={swatch === '#000000' ? 'black' : 'white'}
                    disabled={updateColor.isPending}
                    onClick={() => {
                      setColor(swatch)
                      updateColor.mutate(swatch)
                    }}
                    style={{ backgroundColor: swatch }}
                    className={`size-7 rounded-full border border-border ${
                      color === swatch ? 'ring-2 ring-ring ring-offset-2 ring-offset-background' : ''
                    }`}
                  />
                ))}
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
                    reset
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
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
            <p className="mb-4 bg-destructive/10 px-3 py-2 text-sm text-destructive">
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
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">email</dt>
            <dd>{user?.email ?? account?.email}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">organisation</dt>
            <dd className="truncate font-mono text-xs">{account?.organisation_id}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">provider</dt>
            <dd>{user?.provider}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">member since</dt>
            <dd>{memberSince}</dd>
          </div>
        </dl>
      </SettingsSection>
    </div>
  )
}
