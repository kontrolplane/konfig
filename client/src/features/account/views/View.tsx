import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Check, Copy } from 'lucide-react'
import { api } from '@/lib/api'
import type { User } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { userQuery, userKeys } from '@/features/account/queries'
import { fileToAvatarDataUrl, readableTextColor } from '@/lib/image'
import { cn, copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { RoleBadge } from '@/features/access/components/RoleBadge'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { UserAvatar } from '@/components/UserAvatar'

// Bounded rather than bare `z.string()`. The schema used to constrain nothing,
// so zod never produced a message and there was nothing for a resolver to
// reject: the form was validated in name only. 64 is what the controlplane
// stores; trimming keeps a name of spaces from reading as a name.
const profileSchema = z.object({
  first_name: z.string().trim().max(64, 'keep this to 64 characters or fewer'),
  last_name: z.string().trim().max(64, 'keep this to 64 characters or fewer'),
})
type ProfileValues = z.infer<typeof profileSchema>

// These hex values are the choice itself (the operator is picking the literal
// colour behind their initials), so they are inline rather than themed tokens.
//
// The *offered set* is chrome, though, and the console's palette is a duotone:
// black and white are not in it, so a black avatar sat as the only pure black
// on a cream page. These are the two inks, which is also why the pair still
// works as a light/dark choice - navy is the dark plate and cream is the stock.
// Kept in step with src/brand/tokens.json (color.navy, color.cream).
const BACKGROUNDS = [
  { value: '#14325C', label: 'navy' },
  { value: '#F4E8C1', label: 'cream' },
] as const

// Both picture mutations write the same avatar, so one line reports whichever
// failed: a silently unchanged swatch reads as the console ignoring the click.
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
  // Every save is confirmed. The only signal a write had landed used to be the
  // name changing in the sidebar - off-screen from the form, and nothing at all
  // for a picture or a background - so a successful update was indistinguishable
  // from a click that did nothing. The access page already toasts on every
  // mutation; this page now reads the same.
  const updateProfile = useMutation({
    mutationFn: (params: ProfileValues) => api.user.update(params),
    onSuccess: (updated) => {
      onSaved(updated)
      // Reset from the saved values so the form is clean again and submit locks
      // until something actually changes.
      form.reset({ first_name: updated.first_name, last_name: updated.last_name })
      toast.success('profile updated')
    },
  })
  const updateAvatar = useMutation({
    mutationFn: (avatar: string) => api.user.update({ avatar }),
    onSuccess: (updated, avatar) => {
      onSaved(updated)
      toast.success(avatar ? 'picture updated' : 'picture removed')
    },
  })
  const updateColor = useMutation({
    mutationFn: (avatar_color: string) => api.user.update({ avatar_color }),
    onSuccess: (updated, color) => {
      onSaved(updated)
      toast.success(color ? 'background updated' : 'background reset')
    },
  })

  // A file the browser cannot decode is reported, not swallowed. `accept` is a
  // filter on the picker, not a guarantee: createImageBitmap rejects on a
  // truncated or unsupported image, and the old empty catch turned that into an
  // operator picking a file and watching absolutely nothing happen.
  const [pictureReadError, setPictureReadError] = useState('')

  async function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (!file) return
    setPictureReadError('')
    try {
      updateAvatar.mutate(await fileToAvatarDataUrl(file))
    } catch {
      setPictureReadError('that image could not be read. try a png or jpeg.')
    }
  }

  // The name form is inert until the current name is actually on screen. It used
  // to run over a user that never loaded: form.reset only fires inside the
  // `if (user)` effect, so a failed read left two blank inputs over a live form -
  // type a first name, isDirty unlocks submit, and the PATCH sends last_name: ''
  // and wipes a surname the page never managed to display. The details list
  // below already handled isError; the form above it did not.
  const profileLocked = isPending || isError

  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  const memberSince = user ? new Date(user.created_at).toLocaleDateString() : ''
  const mutationError = updateAvatar.error ?? updateColor.error
  const pictureError =
    pictureReadError ||
    (mutationError
      ? mutationError instanceof Error
        ? mutationError.message
        : 'could not update your picture'
      : '')
  const role = user?.role ?? account?.role
  // Both are in the auth cookie, so they are on screen before the /user read
  // lands; the skeletons below are for the case where even that is missing.
  const email = user?.email ?? account?.email
  const organisationId = account?.organisation_id

  return (
    <div className="space-y-6">
      {/* /account was one of the only shell pages with no h1 at all: it rendered
          PageHeader's description line without its heading, so the page had a
          lead paragraph and nothing naming it. */}
      <PageHeader title="account" description="your profile and identity details." />

      <SettingsSection
        title="picture"
        description="upload a square image, or pick a navy or cream background for your initials."
      >
        <div className="flex flex-wrap items-center gap-5">
          <UserAvatar
            name={fullName}
            email={user?.email ?? account?.email}
            avatar={user?.avatar}
            color={color}
            className="size-20"
            fallbackClassName="text-lg"
          />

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
              <span id="avatar-background" className="block text-ui text-muted-foreground">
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
                      // focus-ring, not the three declarations it is made of:
                      // this button had them re-typed by hand, which is exactly
                      // the drift that utility exists to stop.
                      className={cn(
                        'focus-ring flex size-7 items-center justify-center rounded-full border border-border ring-offset-2 ring-offset-background transition-all disabled:pointer-events-none disabled:opacity-50',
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
            {pictureError}
          </p>
        )}
      </SettingsSection>

      <Form {...form}>
        <form onSubmit={form.handleSubmit((values) => updateProfile.mutate(values))}>
          <SettingsSection
            title="profile"
            description="your name as it appears across konfig."
            footer={
              // `lg` rather than `sm` overridden back up to h-9: the old pair
              // fought the cva variant to land on a height the scale already
              // had a name for. Submit stays locked until something changes, so
              // the button cannot post a no-op update the page then confirms.
              <Button
                type="submit"
                size="lg"
                disabled={updateProfile.isPending || !form.formState.isDirty || profileLocked}
              >
                {updateProfile.isPending ? 'updating…' : 'update'}
              </Button>
            }
          >
            {updateProfile.isError && (
              <p
                role="alert"
                className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {updateProfile.error instanceof Error
                  ? updateProfile.error.message
                  : 'update failed'}
              </p>
            )}
            {isError && (
              <p className="mb-4 text-sm text-muted-foreground">
                could not load your current name. the request to the controlplane failed; reload
                before editing, so a save cannot overwrite what the page could not read.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="first_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>first name</FormLabel>
                    <FormControl>
                      <Input autoComplete="given-name" disabled={profileLocked} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="last_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>last name</FormLabel>
                    <FormControl>
                      <Input autoComplete="family-name" disabled={profileLocked} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </SettingsSection>
        </form>
      </Form>

      <SettingsSection title="details" description="read-only details from your github identity.">
        {/* A failed fetch is not a blank identity: without this the rows below
            would read as though github returned nothing for this account. */}
        {isError && (
          <p className="mb-4 text-sm text-muted-foreground">
            could not load your details. the request to the controlplane failed; reload to try
            again.
          </p>
        )}
        {/* Every row holds its place while the read is out. Only provider and
            member-since used to get a Skeleton: email and organisation rendered
            empty <dd>s, and the role row was absent entirely until `role`
            resolved, so the list grew by a row mid-load and the rows below it
            jumped. Where a value is already known from the cookie (email,
            organisation, role) it is shown straight away rather than skeletoned
            over data we have. */}
        <dl className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">email</dt>
            <dd className="min-w-0 truncate">{email ?? <Skeleton className="h-4 w-40" />}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">organisation</dt>
            {/* The one value on this page an operator pastes into a support
                ticket or a CLI flag, and it was bare truncated mono text: no
                copy affordance, no title, so the only way to get at it was to
                select it out of a clipped cell. */}
            <dd className="flex min-w-0 items-center gap-1">
              {organisationId ? (
                <>
                  <span className="min-w-0 truncate font-mono text-ui" title={organisationId}>
                    {organisationId}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="copy organisation id"
                    onClick={() => copyToClipboard(organisationId, 'organisation id copied')}
                  >
                    <Copy aria-hidden />
                  </Button>
                </>
              ) : (
                <Skeleton className="h-4 w-48" />
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">role</dt>
            <dd>{role ? <RoleBadge role={role} explain /> : <Skeleton className="h-5 w-16" />}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">provider</dt>
            <dd>{isPending ? <Skeleton className="h-4 w-16" /> : user?.provider}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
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
