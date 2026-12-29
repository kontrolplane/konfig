import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useFormState, type Control } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { AlertTriangleIcon, Check, Copy, RefreshCw } from 'lucide-react'
import { api, isTransportError } from '@/lib/api'
import type { User } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { userQuery, userKeys } from '@/features/account/queries'
import { fileToAvatarDataUrl, readableTextColor } from '@/lib/image'
import { cn, copyToClipboard } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { RoleBadge } from '@/features/access/components/RoleBadge'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { subtextClass } from '@/components/typography'
import { UserAvatar } from '@/components/UserAvatar'
import { DateTooltip } from '@/components/DateTooltip'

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
const BACKGROUNDS = [
  { value: '#000000', label: 'black' },
  { value: '#ffffff', label: 'white' },
] as const

// What the picker offers, and what the sentence under the button promises.
//
// Narrower than the `image/*` lib/image will accept, and deliberately: svg has
// no intrinsic size, which is the zero-dimension bitmap lib/image guards
// against, and `image/*` put it in front of the operator as a supported choice
// that then failed. `accept` is only a filter on the picker either way - a drag
// or a renamed file still reaches the decode, which is the honest arbiter.
const ACCEPTED_TYPES = 'image/png,image/jpeg,image/webp,image/gif'

// A field's pending shape: the real label, and a bar where its input will be.
//
// Outside the Form set rather than a Skeleton inside a FormControl, which was
// the first attempt: FormControl clones the field's id, aria-describedby and
// aria-invalid onto whatever it wraps, so the skeleton div ended up carrying the
// id that FormLabel's htmlFor points at - a label associated with a div, which
// is no association at all. `Label` renders data-slot="label", which index.css
// lowercases and monospaces exactly as it does data-slot="form-label", so the
// two read identically either side of the swap.
function FieldSkeleton({ label }: { label: string }) {
  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      <Skeleton className="h-8 w-full" />
    </div>
  )
}

// What to put in front of the operator when a write fails.
//
// §7 keeps an api message verbatim: lib/api already replaces 5xx bodies with a
// generic line, so anything that arrives here is meant to be read. The transport
// case is the one where the console knows something the error does not - the
// request never reached the controlplane, so nothing about the account changed,
// and "nothing was saved" is the part an operator staring at a half-filled form
// actually needs.
function writeFailure(error: unknown, fallback: string): string {
  if (isTransportError(error)) return 'could not reach the controlplane, so nothing was saved.'
  return error instanceof Error ? error.message : fallback
}

// The profile form's submit, on its own so it can own the form's dirty flag.
//
// Reading `form.formState.isDirty` in View subscribed the whole page to it:
// the first keystroke into a name, and the save that clears it again, each
// re-rendered the picture card, the details list and both fields to flip one
// button. `useFormState` scoped to this component keeps that subscription here,
// and the page renders only for the things it actually reads.
function ProfileSubmit({
  control,
  locked,
  pending,
}: {
  control: Control<ProfileValues>
  locked: boolean
  pending: boolean
}) {
  const { isDirty } = useFormState({ control })
  return (
    <Button type="submit" size="lg" disabled={locked || pending || !isDirty} aria-busy={pending}>
      {pending ? 'updating…' : 'update'}
    </Button>
  )
}

// Both picture mutations write the same avatar, so one line reports whichever
// failed: a silently unchanged swatch reads as the console ignoring the click.
export function View() {
  const { account, refresh } = useAuth()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)

  const {
    data: user,
    isPending,
    isError,
    error: readError,
    isFetching,
    refetch,
  } = useQuery(userQuery())

  // Whether the console knows what is currently saved. Every write on this page
  // is a PATCH of fields read from this query, so a read that failed or has not
  // answered is not a surface to write from: submitting the form in that state
  // posts the empty defaults and wipes a name the console never managed to
  // display. `isDirty` alone did not cover it - typing one character into an
  // empty first-name field made the form dirty and the other field was still ''.
  const locked = isPending || isError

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
    // ...and then invalidate the feature's prefix. The exact write above is what
    // makes the save land without a round trip; this is the §7 half, and it is
    // not redundant for the reason query-keys.test.ts exists - the moment
    // anything else is cached under ['user'] (a session list, a preferences
    // read), a setQueryData of one key silently stops refreshing it, and nobody
    // editing that feature would think to come back here.
    queryClient.invalidateQueries({ queryKey: userKeys.all })
    refresh()
  }
  // Every save is confirmed. The only signal a write had landed used to be the
  // name changing in the sidebar - off-screen from the form, and nothing at all
  // for a picture or a background - so a successful update was indistinguishable
  // from a click that did nothing. The access page already toasts on every
  // mutation; this page now reads the same.
  //
  // And every failure is reported, which it was not: these mutations had no
  // onError at all, so a rejected write left `isError` on an object nothing
  // rendered for the colour swatches, and the operator watched the swatch they
  // clicked stay selected. sonner announces, which is why the toast is the
  // report §2 asks for and the panels below it are supplementary rather than
  // live regions - two announcements of one failure is worse than one.
  const updateProfile = useMutation({
    mutationFn: (params: ProfileValues) => api.user.update(params),
    onSuccess: (updated) => {
      onSaved(updated)
      // Reset from the saved values so the form is clean again and submit locks
      // until something actually changes.
      form.reset({ first_name: updated.first_name, last_name: updated.last_name })
      toast.success('profile updated')
    },
    onError: (failure) => toast.error(writeFailure(failure, 'could not update your profile')),
  })
  // One mutation for the picture, and the file decode runs inside it on purpose.
  // It used to happen before mutate(): awaiting createImageBitmap left
  // `isPending` false for the whole decode, so both buttons stayed live and a
  // second pick during a slow decode of a large photo fired two writes. Moving
  // the decode inside puts that wait inside isPending, and a file the browser
  // cannot read - lib/image rejects a non-image, anything over 20MB and a bitmap
  // with no dimensions - arrives in `error` like any other failure instead of
  // needing a second piece of state to carry it.
  const updateAvatar = useMutation({
    mutationFn: async (picture: File | '') =>
      api.user.update({ avatar: picture === '' ? '' : await fileToAvatarDataUrl(picture) }),
    onSuccess: (updated, picture) => {
      onSaved(updated)
      toast.success(picture === '' ? 'picture removed' : 'picture updated')
    },
    onError: (failure) => toast.error(writeFailure(failure, 'could not update your picture')),
  })
  const updateColor = useMutation({
    mutationFn: (avatar_color: string) => api.user.update({ avatar_color }),
    onSuccess: (updated, avatar_color) => {
      onSaved(updated)
      toast.success(avatar_color ? 'background updated' : 'background reset')
    },
    onError: (failure) => {
      // The swatch is set optimistically so the tick lands under the click, and
      // that is only honest if a failure puts it back: the alternative - leaving
      // the ring on a colour the controlplane refused - is the page reporting a
      // preference nobody stored. The saved value is still in the cache, so the
      // rollback is exact rather than a guess.
      setColor(user?.avatar_color ?? '')
      toast.error(writeFailure(failure, 'could not update your background'))
    },
  })

  function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (file) updateAvatar.mutate(file)
  }

  // Which of the two picture writes is in flight, so the button that was clicked
  // is the one that says so. Both go through one mutation, and before this both
  // buttons read as busy whichever had been pressed.
  const removingPicture = updateAvatar.isPending && updateAvatar.variables === ''
  const uploadingPicture = updateAvatar.isPending && !removingPicture

  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  // A failed read renders an em dash, never a blank and never a plausible value:
  // an empty cell beside "provider" reads as an account with no provider, which
  // is a thing the console was never told. The same reason PageHeader hides a
  // count of zero rather than asserting one.
  const unknownValue = isError ? '—' : ''
  const role = user?.role ?? account?.role
  // The signed-in person has not set a name. Loaded, answered, and genuinely
  // empty - §1's empty state rather than its pending one - and worth saying
  // because the console falls back to the email everywhere a name would go, so
  // the absence looks like a display quirk rather than a field nobody filled in.
  const nameUnset = !locked && !fullName

  return (
    <div className="space-y-6">
      {/* /account was one of the only shell pages with no h1 at all: it rendered
          PageHeader's description line without its heading, so the page had a
          lead paragraph and nothing naming it. */}
      <PageHeader title="account" description="your profile and identity details." />

      {/* One report of the failed read, above everything it affects, rather than
          the single line that used to sit inside "details" - the read backs all
          three cards, and the two above it were the ones offering to write. Not
          a live region: it is on screen when the page arrives, so it is content
          the operator navigates to, not an announcement. */}
      {isError && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>your profile could not be loaded</AlertTitle>
          <AlertDescription>
            <p>
              {isTransportError(readError)
                ? 'the request to the controlplane did not arrive.'
                : 'the request to the controlplane failed.'}{' '}
              editing is disabled until it answers, so a save cannot overwrite a profile the console
              could not read.
            </p>
            {/* A retry in place of "reload": refetch() re-asks the one read
                every card here depends on, and a success unlocks the form
                without the operator losing their place. */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-busy={isFetching}
            >
              <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : ''} />
              {isFetching ? 'retrying…' : 'try again'}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {isPending && (
        // One announcement for the whole page's loading surface, not one per
        // skeleton. The skeletons themselves are decoration and ui/skeleton is
        // aria-hidden, so this is the only thing said.
        <span role="status" className="sr-only">
          loading your account
        </span>
      )}

      <SettingsSection
        title="picture"
        description="upload a square image, or pick a black or white background for your initials."
        titleAs="h2"
      >
        <div className="flex flex-wrap items-center gap-5" aria-busy={isPending}>
          <UserAvatar
            name={fullName}
            email={user?.email ?? account?.email}
            // The cookie's copy stands in while the query is in flight or after
            // it failed: it is the same source the sidebar avatar draws on, so
            // the two agree, and initials alone would claim "no picture set" -
            // which is a statement about what is saved, and the console does not
            // know that yet.
            avatar={user?.avatar ?? account?.avatar}
            color={color || (locked ? (account?.avatar_color ?? '') : '')}
            className="size-20"
            fallbackClassName="text-lg"
          />

          {/* min-w-0 so the sentence under the buttons wraps rather than forcing
              this column to its content width: at 375px the avatar plus a
              column floored at "png, jpeg, webp or gif, up to 20 mb" is wider
              than the card, and the card is what scrolls sideways. */}
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInput}
                type="file"
                accept={ACCEPTED_TYPES}
                className="hidden"
                onChange={onPickFile}
                // display:none, so it is neither focusable nor announced: the
                // button below is the control, and it carries the accessible
                // name and the description. A visually-hidden-but-focusable
                // input would be a tab stop with no visible focus ring.
                tabIndex={-1}
                aria-hidden
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={locked || updateAvatar.isPending}
                aria-busy={uploadingPicture}
                aria-describedby="picture-requirements"
                onClick={() => fileInput.current?.click()}
              >
                {uploadingPicture ? 'uploading…' : 'change picture'}
              </Button>
              {user?.avatar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked || updateAvatar.isPending}
                  aria-busy={removingPicture}
                  onClick={() => updateAvatar.mutate('')}
                >
                  {removingPicture ? 'removing…' : 'remove picture'}
                </Button>
              )}
            </div>
            {/* Stated rather than left to the picker's own rejection: the size
                cap in particular is only discovered by waiting for a 12
                megapixel photo to decode and then being told no. Kept in sync
                with lib/image by eye - its MAX_BYTES is not exported, which is
                a drift this sentence cannot see. */}
            <p id="picture-requirements" className={subtextClass}>
              png, jpeg, webp or gif, up to 20 mb. it is cropped to a square and stored at 256px.
            </p>

            <div className="space-y-2">
              <span id="avatar-background" className={cn(subtextClass, 'block')}>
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
                      disabled={locked || updateColor.isPending}
                      aria-busy={updateColor.isPending && updateColor.variables === value}
                      onClick={() => {
                        setColor(value)
                        updateColor.mutate(value)
                      }}
                      style={{ backgroundColor: value, color: readableTextColor(value) }}
                      className={cn(
                        // focus-ring rather than the triple this had spelled
                        // out: tabbing from the buttons above into these
                        // swatches changed ring weight halfway down the card,
                        // which is the drift §6 names the utility for.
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
                    disabled={locked || updateColor.isPending}
                    aria-busy={updateColor.isPending && updateColor.variables === ''}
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

        {/* Supplementary to the toast rather than a second announcement of it:
            the toast is gone in four seconds and this is the report that is
            still there when the operator looks back at the file they picked.
            "that image is too large" is about their file, not about the
            controlplane, and it is the one error on this page they can act on. */}
        {(updateAvatar.isError || updateColor.isError) && (
          <Alert variant="destructive" className="mt-4">
            <AlertTriangleIcon aria-hidden />
            {/* Named separately, because the two writes are two things the
                operator did: a rejected upload and a rejected background arrive
                here through one panel, and a title that said "picture" for both
                sent the operator back to the file they had picked when the
                thing that failed was a swatch. */}
            <AlertTitle>
              {updateAvatar.isError
                ? 'your picture was not changed'
                : 'your background was not changed'}
            </AlertTitle>
            <AlertDescription>
              {/* data-verbatim: an api error string, or lib/image's own
                  sentence, is not ours to re-case. */}
              <p data-verbatim className="break-words">
                {updateAvatar.isError
                  ? writeFailure(updateAvatar.error, 'could not update your picture')
                  : writeFailure(updateColor.error, 'could not update your background')}
              </p>
            </AlertDescription>
          </Alert>
        )}
      </SettingsSection>

      <Form {...form}>
        <form onSubmit={form.handleSubmit((values) => updateProfile.mutate(values))}>
          <SettingsSection
            title="profile"
            description="your name as it appears across konfig."
            titleAs="h2"
            footer={
              // `lg` rather than `sm` overridden back up to h-9: the old pair
              // fought the cva variant to land on a height the scale already
              // had a name for. Submit stays locked until something changes, so
              // the button cannot post a no-op update the page then confirms.
              <ProfileSubmit
                control={form.control}
                locked={locked}
                pending={updateProfile.isPending}
              />
            }
          >
            {updateProfile.isError && (
              <Alert variant="destructive" className="mb-4">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>your profile was not updated</AlertTitle>
                <AlertDescription>
                  <p data-verbatim className="break-words">
                    {writeFailure(updateProfile.error, 'could not update your profile')}
                  </p>
                </AlertDescription>
              </Alert>
            )}
            {nameUnset && (
              <p className={cn(subtextClass, 'mb-4')}>
                you have not set a name yet, so the console shows your email address wherever your
                name would go - the sidebar, audit entries, and beside your avatar.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2" aria-busy={isPending}>
              {isPending ? (
                <>
                  <FieldSkeleton label="first name" />
                  <FieldSkeleton label="last name" />
                </>
              ) : (
                <>
                  <FormField
                    control={form.control}
                    name="first_name"
                    render={({ field }) => (
                      <FormItem>
                        {/* Since this pass, index.css lowercases and monospaces
                            [data-slot='form-label'], so these two read as the
                            rest of the console's labels. Both are our words, so
                            there is nothing here for the voice to misreport -
                            and the values sit in <input>, which it exempts. */}
                        <FormLabel>first name</FormLabel>
                        <FormControl>
                          <Input autoComplete="given-name" {...field} disabled={locked} />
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
                          <Input autoComplete="family-name" {...field} disabled={locked} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </>
              )}
            </div>
          </SettingsSection>
        </form>
      </Form>

      <SettingsSection
        title="details"
        description="read-only details from your github identity."
        titleAs="h2"
      >
        {/* data-verbatim on the values, not on the list: every one of them is
            somebody else's string - an address off the JWT, an organisation id,
            a provider name, a formatted date - and nothing in this card is
            inside a lowercasing selector today. The attribute is what keeps that
            true if it ever is. The labels beside them are our copy and are left
            to the voice.

            grid-cols-kv rather than a row of `flex justify-between`: this
            console has no max-width cap (Layout says why), so on a 2560px
            monitor justify-between put each label at the far left of the card
            and its value 2400px away at the right, which is two columns nobody
            can read across. The named token gives the labels one column as wide
            as the longest of them and the values the rest, aligned down the
            card - and both its tracks are minmax(0,…), so a 60-character
            address breaks inside its column instead of widening the row.

            dt/dd are direct children for that alignment: a per-row wrapper div
            makes each row its own grid and the label column re-sizes per row. */}
        <dl
          className="grid grid-cols-kv items-baseline gap-x-6 gap-y-3 text-sm"
          aria-busy={isPending}
        >
          <dt className="text-muted-foreground">email</dt>
          {/* It wraps rather than truncating: an address can be 60 characters,
              and a truncated one with the tooltip preference off is a value the
              operator cannot read at all.

              break-words and not break-all, which is what this carried. Both
              wrap, and the difference is where: an address is a *structured*
              identifier, so the hyphens in it are already break opportunities
              and normal wrapping uses them. Rendered at a 360px container,
              break-all put the line break inside a word -
              "platform-engineering-onc / all@kontrolplane.example" - and the
              reader has to reassemble "oncall"; break-words breaks after the
              hyphen and every fragment is a whole part of the address. */}
          <dd data-verbatim className="min-w-0 break-words">
            {user?.email ?? account?.email ?? unknownValue}
          </dd>

          <dt className="text-muted-foreground">organisation</dt>
          {/* Same change, same reason, and a uuid shows it more plainly: at
              360px break-all rendered "3f1d8c02-9b47-4a6e-8 / d12-0c7a5e9b4f38",
              splitting the 8d12 group across two lines, so an operator
              comparing this id against a controlplane log has to stitch a group
              back together. break-words breaks between groups instead. */}
          {/* A copy button beside it, because the one thing anybody does with
              an organisation id is paste it somewhere else - a support thread,
              a controlplane query, a log filter - and selecting a uuid by hand
              across a wrapped line picks up half of it. Icon-only and named. */}
          <dd className="flex min-w-0 items-start gap-1.5">
            <span data-verbatim className="min-w-0 break-words font-mono text-ui">
              {account?.organisation_id ?? unknownValue}
            </span>
            {account?.organisation_id && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground"
                aria-label="copy the organisation id"
                onClick={() => copyToClipboard(account.organisation_id, 'organisation id copied')}
              >
                <Copy aria-hidden />
              </Button>
            )}
          </dd>

          {role && (
            <>
              <dt className="text-muted-foreground">role</dt>
              <dd className="min-w-0">
                <RoleBadge role={role} />
              </dd>
            </>
          )}

          <dt className="text-muted-foreground">provider</dt>
          <dd data-verbatim className="min-w-0">
            {isPending ? <Skeleton className="h-4 w-16" /> : (user?.provider ?? unknownValue)}
          </dd>

          {/* "joined" rather than "member since", because the value is now the
              shared DateTooltip's relative phrase ("joined 2y ago") with the
              exact, zoned instant behind it - the pairing AGENTS.md asks of
              every date, which a bare toLocaleDateString() did not have. */}
          <dt className="text-muted-foreground">joined</dt>
          <dd className="min-w-0">
            {isPending ? (
              <Skeleton className="h-4 w-24" />
            ) : isError ? (
              // The em dash a failed read gets. DateTooltip answers "unknown"
              // for a date that is absent or not a date, and the two must stay
              // apart: one means the console was told nothing, the other that
              // it could not ask.
              unknownValue
            ) : (
              <DateTooltip date={user?.created_at} />
            )}
          </dd>
        </dl>
      </SettingsSection>
    </div>
  )
}
