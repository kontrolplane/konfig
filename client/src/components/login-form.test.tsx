import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { ApiError, BASE_URL } from '@/lib/api'

import {
  CONTROLPLANE_UNREACHABLE,
  CREDENTIALS_REJECTED,
  CredentialFields,
  LoginForm,
} from './login-form'

// The login page is the first and only thing a signed-out visitor sees, so every
// state it can be in is somebody's first impression of the product - including
// the one where the controlplane is not there.
//
// What is asserted here is almost entirely about telling states apart. The page
// used to collapse them: it read the available sign-in methods and rendered
// `data ?? { enabled: true, github: true, basic: false }`, so "still asking",
// "asked and got nothing", and "github is configured" were one reading - a
// github button. A visitor whose controlplane was down got a button that did
// nothing and no way to tell that from a browser problem, and a deployment with
// username/password configured got that button swapped for two input fields a
// moment after it painted.
//
// The same collapse existed on the submit path: every rejected sign-in said "that
// username and password did not match", including the ones where nothing had
// checked the password at all.

const METHODS = ['authentication', 'methods'] as const

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it intends to retry it - so without `retryOnMount`
// off, every seeded error below renders as a skeleton and the error assertions
// pass against a grey bar.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// react-dom/server emits some attributes with the spelling the JSX used
// (`autoComplete`, `noValidate`) rather than the html one the client renderer
// sets, so attribute assertions are made against a lowercased copy. What is
// being pinned is that the attribute is there at all.
const attrs = (markup: string) => markup.toLowerCase()

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

// The two links in the footer are real destinations; an unknown `to` throws into
// the router's boundary, which renders an empty string and would quietly satisfy
// every `not.toContain` in this file.
async function render(
  seed: (client: QueryClient) => void | Promise<void>,
  props: { redirectTo?: string } = {},
): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  await seed(client)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/login',
        component: () => <LoginForm {...props} />,
      }),
      createRoute({ getParentRoute: () => rootRoute, path: '/legal/terms' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/legal/privacy' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/login'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )

  // A render that threw is an empty string inside the boundary, and an empty
  // string contains none of the copy asserted below.
  expect(markup.length).toBeGreaterThan(500)

  return { markup, body: text(markup) }
}

const pending = () => render(() => {})

const failed = (error: unknown) =>
  render((client) =>
    client.prefetchQuery({ queryKey: METHODS, queryFn: () => Promise.reject(error) }),
  )

const offered = (
  methods: { enabled: boolean; github: boolean; basic: boolean },
  props: { redirectTo?: string } = {},
) =>
  render((client) => {
    client.setQueryData(METHODS, methods)
  }, props)

describe('the sign-in methods this controlplane offers', () => {
  // §1 pending. The skeleton stands in for one full-width control because
  // github-only is the common deployment; what matters is that it is not a
  // provider button, because a button that turns out not to be configured is a
  // click an operator has already made by the time it disappears.
  it('shows a skeleton, and no provider, while it is still asking', async () => {
    const { markup, body } = await pending()

    expect(markup).toContain('data-slot="skeleton"')
    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('role="status"')
    expect(body).toContain('checking which sign-in methods this controlplane offers')

    expect(body).not.toContain('continue with github')
    expect(body).not.toContain('username')
    expect(body).not.toContain('could not be reached')
  })

  // §1 error, and the worst first impression the product has: nothing answered.
  // A spinner or an empty card here reads as a broken browser, so the page has
  // to name the controlplane and the address it is asking.
  it('names the controlplane, and the address, when nothing answered', async () => {
    const { markup, body } = await failed(new TypeError('Failed to fetch'))

    expect(body).toContain('the controlplane could not be reached')
    expect(body).toContain(BASE_URL)
    expect(body).toContain('try again')

    expect(markup).not.toContain('data-slot="skeleton"')
    expect(body).not.toContain('continue with github')
    // The empty reading - a controlplane that answered and has nothing
    // configured - sends an operator to their environment variables. Offering
    // that when the request never landed is the login page's version of the bug
    // `features/list-failure.test.tsx` exists to prevent.
    expect(body).not.toContain('no sign-in method is configured')
  })

  // Error is not one reading either. A controlplane that answers 404 is running
  // and reachable - it is too old to have this endpoint - and telling its
  // operator it "could not be reached" sends them to check a process that is up.
  it('says something different when the controlplane answered with an error', async () => {
    const { body } = await failed(new ApiError(404, '404 page not found'))

    expect(body).toContain('the controlplane answered')
    // §7: a 4xx body is the controlplane's own words and is the only specific
    // thing on the page, so it is rendered as given rather than re-worded.
    expect(body).toContain('404 page not found')
    expect(body).not.toContain('could not be reached')
  })

  it('never renders two of the three readings at once', async () => {
    const { body: still } = await pending()
    const { body: unreachable } = await failed(new TypeError('Failed to fetch'))
    const { body: answered } = await failed(new ApiError(404, '404 page not found'))

    expect(still).not.toBe(unreachable)
    expect(unreachable).not.toBe(answered)

    for (const body of [still, unreachable, answered]) {
      expect(body).not.toContain('continue with github')
    }
  })

  describe('once it has answered', () => {
    it('offers github alone when that is all that is configured', async () => {
      const { markup, body } = await offered({ enabled: true, github: true, basic: false })

      expect(body).toContain('continue with github')
      expect(body).not.toContain('username')
      expect(markup).not.toContain('data-slot="skeleton"')
      expect(body).not.toContain('could not be reached')
    })

    it('offers the credential form alone when that is all that is configured', async () => {
      const { markup, body } = await offered({ enabled: true, github: false, basic: true })

      expect(body).toContain('username')
      expect(body).toContain('password')
      expect(attrs(markup)).toContain('autocomplete="current-password"')
      // A phone keyboard would otherwise capitalise and autocorrect the
      // username, which then fails as a wrong password.
      expect(attrs(markup)).toContain('autocapitalize="none"')
      expect(attrs(markup)).toContain('spellcheck="false"')
      expect(body).not.toContain('continue with github')
    })

    it('separates the two with a divider when both are configured', async () => {
      const { body } = await offered({ enabled: true, github: true, basic: true })

      expect(body).toContain('continue with github')
      expect(body).toContain('username')
      expect(body).toContain(' or ')
    })

    // A controlplane with no database has authentication off entirely: every
    // route is open, so a sign-in form would be a door onto an open house.
    it('says so when authentication is off altogether', async () => {
      const { body } = await offered({ enabled: false, github: false, basic: false })

      expect(body).toContain('authentication is off')
      expect(body).toContain('continue to the console')
      expect(body).not.toContain('no sign-in method is configured')
    })

    // The deep link the auth gate carried here is honoured on the way through
    // even when there is nothing to sign in to - and only the validated value
    // reaches the form, so the bare default is still the dashboard.
    it('continues to where the visitor was headed, or the dashboard', async () => {
      const headed = await offered(
        { enabled: false, github: false, basic: false },
        { redirectTo: '/agents/a-1?tab=packages' },
      )
      expect(headed.markup).toContain('href="/agents/a-1?tab=packages"')

      const bare = await offered({ enabled: false, github: false, basic: false })
      expect(bare.markup).toMatch(/href="\/"[^>]*>continue to the console/)
    })

    // This surface's §1 empty state, and the only reading that is an operator's
    // own omission rather than a deployment choice - so it is the one that names
    // the variables to set.
    it('names the variables to set when nothing at all is configured', async () => {
      const { body } = await offered({ enabled: true, github: false, basic: false })

      expect(body).toContain('no sign-in method is configured')
      expect(body).toContain('GITHUB_CLIENT_ID')
      expect(body).toContain('BASIC_AUTH_USER')
      expect(body).not.toContain('continue with github')
      expect(body).not.toContain('could not be reached')
    })
  })
})

// The form, driven directly. There is no jsdom here so nothing can be typed or
// clicked, but the two things worth pinning are both states the component is
// handed rather than states it discovers: the in-flight flag, and the error the
// form control holds after a rejected submit.
type Values = { username: string; password: string }

function Harness({ onReady }: { onReady: (form: UseFormReturn<Values>) => void }) {
  const form = useForm<Values>({ defaultValues: { username: '', password: '' } })
  onReady(form)
  return null
}

function field(
  set?: (form: UseFormReturn<Values>) => void,
  options: { pending?: boolean } = {},
): string {
  let form: UseFormReturn<Values> | undefined
  renderToStaticMarkup(
    <Harness
      onReady={(f) => {
        form = f
      }}
    />,
  )
  if (!form) throw new Error('the harness never produced a form')
  set?.(form)

  return renderToStaticMarkup(
    <CredentialFields form={form} pending={options.pending ?? false} submit={() => {}} />,
  )
}

describe('the credential form', () => {
  // §2: a real <form> with a real submit button, so Enter submits, and the
  // autocomplete tokens a password manager needs to offer the saved login.
  it('is a form a password manager and a keyboard can both use', () => {
    const markup = field()

    expect(markup).toContain('<form')
    expect(markup).toContain('type="submit"')
    expect(attrs(markup)).toContain('autocomplete="username"')
    expect(attrs(markup)).toContain('autocomplete="current-password"')
    expect(markup).toContain('type="password"')
    // Nothing is validated by the browser, so the zod schema is the only
    // validation and its messages are the ones that get announced.
    expect(attrs(markup)).toContain('novalidate')
    // Focus lands in the first field on arrival rather than on the document.
    expect(attrs(markup)).toContain('autofocus')
  })

  // Labels, not placeholders: a placeholder is not a label and disappears the
  // moment someone types into the field it was describing.
  it('labels the fields with real labels tied to the inputs', () => {
    const markup = field()
    const labelled = [...markup.matchAll(/<label[^>]*\sfor="([^"]*)"/g)].map((m) => m[1])

    expect(labelled).toHaveLength(2)
    for (const id of labelled) expect(markup).toContain(`id="${id}"`)
    expect(markup).not.toContain('placeholder=')
  })

  describe('the submit button', () => {
    // §7: both `disabled` and `aria-busy`, and the label changes - the wait is a
    // network round trip, so it is long enough to be noticed. `disabled` is also
    // what stops the browser's implicit submission, which is how a second Enter
    // used to post the credentials twice.
    it('reads as in flight while the sign-in is in flight', () => {
      const busy = field(undefined, { pending: true })

      expect(busy).toContain('aria-busy="true"')
      expect(busy).toContain('disabled=""')
      expect(busy).toContain('signing in…')
    })

    it('reads as idle otherwise', () => {
      const idle = field()

      expect(idle).toContain('aria-busy="false"')
      // `disabled=""`, not `disabled`: the button's class list carries
      // `disabled:pointer-events-none`, which is a variant and not the state.
      expect(idle).not.toContain('disabled=""')
      expect(idle).not.toContain('signing in…')
      expect(text(idle)).toContain('sign in')
    })
  })

  describe('a rejected sign-in', () => {
    // The rejection the controlplane can actually distinguish. Both fields are
    // marked invalid because it will not say which half was wrong, and the
    // sentence sits under the password: one message, two fields to revisit.
    it('marks both fields and says the pair did not match', () => {
      const markup = field((form) => {
        form.setError('username', { message: '' })
        form.setError('password', { message: CREDENTIALS_REJECTED })
      })

      expect(markup).toContain(CREDENTIALS_REJECTED)
      expect(markup).toContain('role="alert"')
      expect([...markup.matchAll(/aria-invalid="true"/g)]).toHaveLength(2)
      expect(markup).not.toContain(CONTROLPLANE_UNREACHABLE)
    })

    // The other reading, and the reason the one above is about *which* sentence
    // rendered rather than about a string being absent. Nothing checked the
    // password here, so blaming it sends someone to their password manager while
    // the thing that is broken says nothing - §1's error-vs-empty rule, as
    // error-vs-error.
    it('blames nobody when the controlplane never answered', () => {
      const markup = field((form) => form.setError('root', { message: CONTROLPLANE_UNREACHABLE }))

      expect(markup).toContain(CONTROLPLANE_UNREACHABLE)
      // Announced, because it appears in response to a submit the user just made
      // rather than being on the page to be navigated to (§2).
      expect(markup).toContain('role="alert"')
      // Not attached to a field: "the controlplane could not be reached" under
      // the password input reads as a problem with the password.
      expect(markup).not.toContain('aria-invalid="true"')
      expect(markup).not.toContain(CREDENTIALS_REJECTED)
    })

    it('keeps the two sentences distinct', () => {
      expect(CREDENTIALS_REJECTED).not.toBe(CONTROLPLANE_UNREACHABLE)
      expect(CREDENTIALS_REJECTED).not.toContain('controlplane')
      expect(CONTROLPLANE_UNREACHABLE).not.toContain('did not match')

      const rejected = field((form) => form.setError('password', { message: CREDENTIALS_REJECTED }))
      const unreachable = field((form) =>
        form.setError('root', { message: CONTROLPLANE_UNREACHABLE }),
      )

      expect(rejected).not.toBe(unreachable)
    })
  })
})
