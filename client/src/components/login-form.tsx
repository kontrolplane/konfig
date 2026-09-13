import { useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useForm } from 'react-hook-form'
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
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Logo } from '@/components/Logo'
import { api, ApiError, BASE_URL } from '@/lib/api'

// Which doors this controlplane actually has. GitHub OAuth needs an app
// configured; username/password needs BASIC_AUTH_USER/PASSWORD. Until the answer
// arrives, assume GitHub (the common deployment) so the page does not flicker.
function useAuthenticationMethods() {
  const { data, isPending, isError } = useQuery({
    queryKey: ['authentication', 'methods'],
    queryFn: () => api.authentication.methods(),
    staleTime: Infinity,
    retry: false,
  })
  // The fallback is for the moment before the answer lands, not for a
  // controlplane that never answers. Returning it on error too meant an
  // unreachable deployment rendered a confident github button that goes
  // nowhere, on the one page whose entire job is getting somebody in - the same
  // shape as the bare catch below, which used to blame the operator's password
  // for the server being down.
  return {
    methods: data ?? { enabled: true, github: true, basic: false },
    isPending,
    isError,
  }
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

// Username/password sign-in. The server sets the Authorization cookie, so a full
// page load lands in the app with the session in place; that also resolves the
// organisation the account belongs to (the fleet lives in one organisation, and
// the console shows the caller's).
//
// react-hook-form + zod like every other form in the console, rather than the
// four useStates and hand-rolled `pending` this used to carry - and the Form
// primitives specifically, because the rejection used to render as a loose <p>
// with no role and no link to either field: a screen-reader user submitted the
// only form standing between them and the console and heard nothing at all.
//
// The rejection is set on both fields on purpose. The controlplane will not say
// which half was wrong (and should not), so both are marked invalid, while only
// the password carries the sentence - one message, two fields that need
// revisiting.
function PasswordForm() {
  const form = useForm<CredentialValues>({
    resolver: zodResolver(credentialsSchema),
    defaultValues: { username: '', password: '' },
    mode: 'onTouched',
  })
  // Everything that is not a rejected credential. Held outside react-hook-form
  // because it is not about a field.
  const [failure, setFailure] = useState<string | null>(null)

  // Only a 401 means the credentials were wrong.
  //
  // A bare catch reported every failure that way - an unreachable controlplane,
  // a 500, a TLS error - so the one person whose backend was down was told to go
  // and reset a password that was never the problem. The two cases want
  // different words and different placement: a rejected credential belongs on
  // the field, and everything else is about the server rather than about
  // anything the operator typed, so it goes above the form where it is not
  // mistaken for a validation message.
  async function submit(values: CredentialValues) {
    setFailure(null)
    try {
      await api.authentication.login(values.username, values.password)
      window.location.assign('/')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        form.setError('username', { message: '' })
        form.setError('password', { message: 'that username and password did not match' })
        return
      }
      setFailure(
        error instanceof ApiError
          ? `the controlplane refused the sign-in (${error.status}). ${error.message}`
          : 'could not reach the controlplane. check that it is running and try again.',
      )
    }
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
        {failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription data-verbatim>{failure}</AlertDescription>
          </Alert>
        )}
        <FormField
          control={form.control}
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>username</FormLabel>
              <FormControl>
                <Input autoComplete="username" autoFocus {...field} />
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
        <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? 'signing in…' : 'sign in'}
        </Button>
      </form>
    </Form>
  )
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

export function LoginForm({ className, ...props }: ComponentProps<'div'>) {
  const { methods, isPending, isError } = useAuthenticationMethods()

  return (
    <div className={cn('flex flex-col gap-12', className)} {...props}>
      <div className="flex justify-center pt-2">
        <Logo className="text-3xl" />
      </div>
      <Card>
        <CardHeader className="gap-4 text-left">
          {/* asChild so the card's visible title IS the page's h1. It was a
              div, so the first screen anyone reaches had no heading at all, and
              Login.tsx carried an sr-only h1 to stand in for it - two titles
              saying the same thing, one of them invisible. */}
          <CardTitle asChild className="text-2xl tracking-tight">
            <h1>welcome back</h1>
          </CardTitle>
          <CardDescription className="text-balance leading-relaxed">
            one controlplane for your fleet of agents. declare desired state, dispatch tasks, and
            keep an eye on every host, all from a single place.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5 pt-4">
          {/* Which doors exist is not known yet. A skeleton pair rather than the
              optimistic guess: rendering a github button and then swapping it
              for a password form is a worse first impression than a beat of
              nothing, and on a slow link somebody clicks the wrong one. */}
          {isPending && (
            <div className="flex flex-col gap-3" aria-hidden>
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          )}

          {/* The controlplane did not answer, so there is nothing honest to
              offer. Naming the url is what turns this from "it's broken" into
              something the reader can act on - it is almost always a
              misconfigured VITE_API_URL or a stack that is not up. */}
          {isError && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                <span>could not reach the controlplane at </span>
                <code data-verbatim className="text-ui">
                  {BASE_URL || window.location.origin}
                </code>
                <span>
                  , so the sign-in methods it offers are unknown. check that it is running.
                </span>
              </AlertDescription>
            </Alert>
          )}

          {!isPending && !isError && methods.basic && <PasswordForm />}

          {!isPending && !isError && methods.basic && methods.github && (
            <div className="flex items-center gap-3 text-ui text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              or
              <span className="h-px flex-1 bg-border" />
            </div>
          )}

          {!isPending && !isError && methods.github && <GithubButton />}

          {/* A controlplane with no database has authentication off: every route
              is open, so there is nothing to sign in to. */}
          {!isPending && !isError && !methods.enabled && (
            <div className="space-y-3 text-sm text-muted-foreground">
              <p>
                this controlplane runs without a database, so authentication is off and no sign-in
                is needed.
              </p>
              <Button asChild variant="outline" className="w-full">
                <a href="/">continue to the console</a>
              </Button>
            </div>
          )}

          {!isPending && !isError && methods.enabled && !methods.basic && !methods.github && (
            <p className="text-sm text-muted-foreground">
              no sign-in method is configured on this controlplane. set{' '}
              <code className="text-ui">GITHUB_CLIENT_ID</code>/
              <code className="text-ui">GITHUB_CLIENT_SECRET</code> for github, or{' '}
              <code className="text-ui">BASIC_AUTH_USER</code>/
              <code className="text-ui">BASIC_AUTH_PASSWORD</code> for username and password.
            </p>
          )}
        </CardContent>
      </Card>
      <p className="px-6 text-left text-ui leading-relaxed text-muted-foreground [&_a]:underline">
        by continuing, you agree to our <Link to="/legal/terms">terms of service</Link> and{' '}
        <Link to="/legal/privacy">privacy policy</Link>.
      </p>
    </div>
  )
}
