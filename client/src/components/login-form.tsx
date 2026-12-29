import type { ComponentProps } from 'react'
import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useForm, useFormState, type UseFormReturn } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { Logo } from '@/components/Logo'
import { ApiError, BASE_URL, api } from '@/lib/api'

// Whether the controlplane answered at all.
//
// `lib/api` throws `ApiError` only once a response came back, so an ApiError
// means the controlplane is up and said something - and its status is what
// separates "your credentials were rejected" from "that endpoint is not there".
// Any other rejection is `fetch` itself failing: dns, connection refused, tls,
// cors, an offline browser. Nothing answered and nothing was checked.
//
// §1's error-vs-empty rule applies on this page as error-vs-error, and it is the
// distinction the page used to collapse. Every failure became "that username and
// password did not match", so an operator whose controlplane was down was sent
// to their password manager while the thing that was actually broken said
// nothing at all. The inverse is the same lie pointing the other way: telling
// someone the controlplane is unreachable when they simply mistyped.
function answered(error: unknown): error is ApiError {
  return error instanceof ApiError
}

// The two readings a rejected sign-in can produce, named because the whole point
// is that they are two and never swap places. Exported so the test can assert
// they stay distinct - the same promise `features/list-failure.test.tsx` makes
// for a failed list against an empty one.
export const CREDENTIALS_REJECTED = 'that username and password did not match'

export const CONTROLPLANE_UNREACHABLE =
  'the controlplane could not be reached, so your sign-in was never checked. it may be down, or this console may be pointed at the wrong address.'

// Which doors this controlplane actually has. GitHub OAuth needs an app
// configured; username/password needs BASIC_AUTH_USER/PASSWORD.
//
// The query is returned whole rather than collapsed to
// `data ?? { enabled: true, github: true, basic: false }`, which is what this
// used to do. That guess merged three states into one: a controlplane with
// username/password configured painted a github button and swapped it for two
// input fields a moment later, and a controlplane that was simply down painted a
// github button that could never work - a signed-out visitor's only reading of a
// dead system was a button that did nothing.
function useAuthenticationMethods() {
  return useQuery({
    queryKey: ['authentication', 'methods'],
    queryFn: ({ signal }) => api.authentication.methods({ signal }),
    staleTime: Infinity,
    retry: false,
  })
}

// The address this console is asking. It is the half of the problem the console
// knows and the operator cannot see: a bundle served from the wrong host, or
// built against a controlplane that has since moved, looks exactly like one that
// is down. `data-verbatim` and `break-all` because it is configuration, not our
// copy, and a fully-qualified url with a port will not fit on a phone.
function ControlplaneAddress() {
  return (
    <span data-verbatim className="break-all text-foreground">
      {BASE_URL}
    </span>
  )
}

// §1 pending, at the shape of what replaces it.
//
// A single full-width control, because github-only is the common deployment and
// so the shape that most often lands; drawing the whole password form would be
// the larger shift for everyone who does not get it. One `role="status"` for the
// surface rather than one per bar, and the bar itself is `aria-hidden` by
// Skeleton's own default.
function MethodsPending() {
  return (
    <div className="flex flex-col gap-5">
      <div role="status">
        <span className="sr-only">checking which sign-in methods this controlplane offers</span>
      </div>
      <Skeleton className="h-8 w-full" />
    </div>
  )
}

// §1 error, and the worst-case first impression of the product: this is what a
// signed-out visitor sees when the controlplane is unreachable. It has to say
// so, because the alternatives - a spinner, or an empty card, or a sign-in
// button that fails silently - all read as "your browser is broken".
//
// Not a live region: it is here on arrival and is content to navigate, not an
// announcement (§2). The retry is a real one - a controlplane coming up a second
// after the console loaded is the ordinary case on a fresh deployment, and
// without it the only way forward is a page reload.
function MethodsError({
  error,
  retry,
  retrying,
}: {
  error: unknown
  retry: () => void
  retrying: boolean
}) {
  return (
    <div className="flex flex-col gap-4 text-sm leading-relaxed text-muted-foreground">
      {answered(error) ? (
        <>
          <p>
            the controlplane answered, but could not say which sign-in methods it offers, so this
            page does not know which of them would work.
          </p>
          {/* Verbatim: `lib/api` keeps a 4xx body exactly as the controlplane
              wrote it and replaces a 5xx one with a generic line, so re-wording
              it here would throw away the only specific thing on the page (§7).
              `data-verbatim` in case it ever lands inside chrome that
              lowercases - an api string is not our copy. */}
          <p data-verbatim className="break-words text-foreground">
            {error.message}
          </p>
        </>
      ) : (
        <p>
          the controlplane could not be reached, so this page cannot tell which sign-in methods it
          offers. it may be down, or this console may be pointed at the wrong address - it is asking{' '}
          <ControlplaneAddress />.
        </p>
      )}
      <Button
        variant="outline"
        className="w-full"
        onClick={retry}
        disabled={retrying}
        aria-busy={retrying}
      >
        {retrying ? 'retrying…' : 'try again'}
      </Button>
    </div>
  )
}

// Username/password sign-in. The server sets the Authorization cookie, so a full
// page load lands in the app with the session in place; that also resolves the
// organisation the account belongs to (the fleet lives in one organisation, and
// the console shows the caller's).
const credentialsSchema = z.object({
  username: z.string().min(1, 'username is required'),
  password: z.string().min(1, 'password is required'),
})
type CredentialValues = z.infer<typeof credentialsSchema>

// The fields as a call site writes them, with the form and the in-flight flag
// passed in rather than created here.
//
// That split is the one `components/ui/form.test.tsx` already uses, and it is
// what makes this form testable at all: there is no jsdom here, so a test cannot
// type or click. Handed the form, it can put it into the exact state a rejected
// submit leaves behind - a field error for a bad credential, a root error for an
// unreachable controlplane - and assert the two render as different things in
// different places. Handed `pending`, it can assert the button's in-flight
// reading without waiting on a network call that does not exist.
//
// The rejection is set on both fields on purpose. The controlplane will not say
// which half was wrong (and should not), so both are marked invalid, while only
// the password carries the sentence - one message, two fields that need
// revisiting.
export function CredentialFields({
  form,
  pending,
  submit,
}: {
  form: UseFormReturn<CredentialValues>
  pending: boolean
  submit: (values: CredentialValues) => void | Promise<void>
}) {
  // Read through `useFormState` rather than `form.formState`: the latter is a
  // snapshot the owning component's `useForm` took at its last render, so a
  // component handed the form reads an error that may not have arrived yet.
  // `useFormState` subscribes to the form control itself, which is what
  // FormMessage already does for the field errors below - so the root message
  // and the field messages cannot end up describing different submits.
  const { errors } = useFormState({ control: form.control })
  const root = errors.root?.message

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>username</FormLabel>
              {/* A phone keyboard capitalises and autocorrects a text field by
                  default, so "levi" went in as "Levi" and was rejected as a
                  wrong password. Usernames are identifiers, not prose. */}
              <FormControl>
                <Input
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>password</FormLabel>
              <FormControl>
                <Input type="password" autoComplete="current-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Anything that is not the credentials being rejected belongs to the
            form, not to a field: "the controlplane could not be reached" under
            the password input reads as a problem with the password. `role=alert`
            because unlike the panels above it, this appears in response to
            something the user just did, and a failed submit that is only drawn
            is a silent no-op for anyone not watching this spot (§2).
            `data-verbatim` because the sentence can be an api string. */}
        {root && (
          <p role="alert" data-verbatim className="text-ui leading-relaxed text-destructive">
            {root}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={pending} aria-busy={pending}>
          {pending ? 'signing in…' : 'sign in'}
        </Button>
      </form>
    </Form>
  )
}

function PasswordForm({ redirectTo }: { redirectTo?: string }) {
  const form = useForm<CredentialValues>({
    resolver: zodResolver(credentialsSchema),
    defaultValues: { username: '', password: '' },
    mode: 'onTouched',
  })

  // A disabled submit button is what stops the browser's implicit submission on
  // Enter - clicking a disabled default button does nothing - so the
  // `disabled={pending}` in CredentialFields is a guard and not just a look.
  // This ref is the rest of it: two
  // Enters landing in the same frame beat the re-render that disables the
  // button, and the second one posts the credentials again. `formState` cannot
  // serve as the guard because react-hook-form flips `isSubmitting` before it
  // calls this, so by here it is already true for *this* submit.
  const inFlight = useRef(false)

  async function submit(values: CredentialValues) {
    if (inFlight.current) return
    inFlight.current = true
    form.clearErrors('root')

    try {
      await api.authentication.login(values.username, values.password)
      // Deliberately a document navigation and not the router: the cookie has
      // just been set and `lib/auth` decodes the account from it when the
      // provider is constructed, so a full load is what puts the session in
      // place. Nothing clears `inFlight` on this path on purpose - the page is
      // on its way out, and a form that re-enables itself mid-navigation is a
      // second sign-in waiting to happen.
      //
      // Back to where the visitor was headed when the auth gate sent them here,
      // or the dashboard when nothing was. `redirectTo` is only ever the value
      // `loginRoute.validateSearch` produced, which has already narrowed it to
      // a same-origin path that is not /login itself - reading it straight off
      // `window.location` here would be an open redirect off the back of a
      // sign-in, which is why it arrives as a prop and not from the url.
      window.location.assign(redirectTo ?? '/')
    } catch (error) {
      inFlight.current = false

      // A 401 here is the one 4xx whose body is worth less than the sentence we
      // can write. `pkg/handlers/authentication_basic.go` answers
      // `http.Error(w, "Unauthorized", 401)`, and `lib/api` falls back to
      // `response.statusText` when there is no body at all, so verbatim means
      // rendering the word "Unauthorized" under the password field - which tells
      // an operator nothing the field does not already imply. The status carries
      // the meaning, so we write the copy. Every other 4xx still goes through
      // untouched, because those bodies are the specific thing (§7).
      if (answered(error) && (error.status === 401 || error.status === 403)) {
        form.setError('username', { message: '' })
        form.setError('password', { message: CREDENTIALS_REJECTED })
        return
      }

      form.setError('root', {
        message: answered(error) ? error.message : CONTROLPLANE_UNREACHABLE,
      })
    }
  }

  return <CredentialFields form={form} pending={form.formState.isSubmitting} submit={submit} />
}

function GithubButton() {
  return (
    <Button asChild variant="outline" className="w-full">
      <a href={api.authentication.githubLoginUrl}>
        <svg viewBox="0 0 16 16" aria-hidden="true" className="fill-current">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
        </svg>
        continue with github
      </a>
    </Button>
  )
}

// The sign-in options, once the controlplane has said which it has. Four
// distinguishable readings and not one: both methods, one method, authentication
// switched off entirely, and enabled-but-nothing-configured - which is this
// surface's §1 empty state, and the only one that is an operator's own mistake
// rather than a deployment choice.
function Methods({
  enabled,
  github,
  basic,
  redirectTo,
}: {
  enabled: boolean
  github: boolean
  basic: boolean
  redirectTo?: string
}) {
  return (
    <>
      {basic && <PasswordForm redirectTo={redirectTo} />}

      {basic && github && (
        <div className="flex items-center gap-3 text-ui text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          or
          <span className="h-px flex-1 bg-border" />
        </div>
      )}

      {github && <GithubButton />}

      {/* A controlplane with no database has authentication off: every route
          is open, so there is nothing to sign in to. */}
      {!enabled && (
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            this controlplane runs without a database, so authentication is off and no sign-in is
            needed.
          </p>
          <Button asChild variant="outline" className="w-full">
            <a href={redirectTo ?? '/'}>continue to the console</a>
          </Button>
        </div>
      )}

      {enabled && !basic && !github && (
        <p className="text-sm leading-relaxed text-muted-foreground">
          no sign-in method is configured on this controlplane. set{' '}
          <code className="text-ui">GITHUB_CLIENT_ID</code>/
          <code className="text-ui">GITHUB_CLIENT_SECRET</code> for github, or{' '}
          <code className="text-ui">BASIC_AUTH_USER</code>/
          <code className="text-ui">BASIC_AUTH_PASSWORD</code> for username and password.
        </p>
      )}
    </>
  )
}

// `redirectTo` is optional so the form still renders on its own (the tests do);
// Login reads it from the validated route search and hands it down.
export function LoginForm({
  className,
  redirectTo,
  ...props
}: ComponentProps<'div'> & { redirectTo?: string }) {
  // Kept as the query object rather than destructured: TanStack v5's result is a
  // discriminated union, and reading `isPending` off it is what narrows `data`
  // to defined in the branch below. Pulling the fields into separate consts
  // compiles the narrowing away and puts a `data!` back in the markup.
  const methods = useAuthenticationMethods()

  return (
    <div className={cn('flex flex-col gap-12', className)} {...props}>
      <div className="flex justify-center pt-2">
        <Logo className="text-3xl" />
      </div>
      <Card>
        <CardHeader className="gap-4 text-left">
          <CardTitle className="text-2xl tracking-tight">welcome back</CardTitle>
          <CardDescription className="text-balance leading-relaxed">
            one control plane for your fleet of agents. declare desired state, dispatch tasks, and
            keep an eye on every host, all from a single place.
          </CardDescription>
        </CardHeader>
        {/* aria-busy on the container whose content is being swapped, not on the
            skeleton inside it (§2). */}
        <CardContent className="flex flex-col gap-5 pt-4" aria-busy={methods.isPending}>
          {methods.isPending ? (
            <MethodsPending />
          ) : methods.isError ? (
            <MethodsError
              error={methods.error}
              retry={() => void methods.refetch()}
              retrying={methods.isFetching}
            />
          ) : (
            <Methods
              enabled={methods.data.enabled}
              github={methods.data.github}
              basic={methods.data.basic}
              redirectTo={redirectTo}
            />
          )}
        </CardContent>
      </Card>
      <p className="px-6 text-left text-ui leading-relaxed text-muted-foreground">
        by continuing, you agree to our{' '}
        <Link to="/legal/terms" className="prose-link">
          terms of service
        </Link>{' '}
        and{' '}
        <Link to="/legal/privacy" className="prose-link">
          privacy policy
        </Link>
        .
      </p>
    </div>
  )
}
