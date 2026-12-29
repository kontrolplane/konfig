import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ApiError, TRANSPORT_ERROR_MESSAGE, TRANSPORT_STATUS } from '@/lib/api'
import type { User } from '@/lib/api/types'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { userKeys } from '@/features/account/queries'
import { View } from './views/View'

// The account page reads one thing - GET /user - and writes four: a name, a
// picture, a background colour, and (through the cookie the controlplane
// re-mints) the name in the sidebar. It had nine references to `isPending`,
// three to `isError` and no reading at all for either of the two states that
// matter most on a page of forms:
//
//   - a read that failed is not an empty profile. The form's defaults are two
//     empty strings, so a failed read left an editable form over a profile the
//     console had never seen, and one character typed into it made the form
//     dirty enough to submit - PATCHing '' over a name that was fine.
//   - a person with no name set is not a person whose name could not be read.
//     Both leave the same two empty fields, and only one of them is something
//     the operator can do anything about.

const RETRYLESS = { retry: false, retryOnMount: false } as const

// A real record, with the casing that motivates index.css's `data-verbatim`
// escape hatch. Every field here is somebody else's string: lowercasing any of
// it is the console restating what it was told.
const USER = {
  id: 'u-1',
  organisation_id: 'org-1',
  email: 'Levi.van.Noort@Example.COM',
  first_name: 'Levi',
  last_name: 'van Noort',
  avatar: '',
  avatar_color: '',
  provider: 'GitHub',
  role: 'owner',
  created_at: '2026-03-04T09:00:00Z',
} as unknown as User

type Mode = 'pending' | 'failed' | 'unreachable' | 'named' | 'nameless'

// AuthProvider reads the signed-in account off document.cookie at construction,
// and there is no DOM here: an empty cookie is the least privileged reading, so
// everything the page renders comes from the query rather than from the JWT.
// Mirrors features/list-failure.test.tsx.
function withDocument<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had)
    Object.defineProperty(globalThis, 'document', { value: { cookie: '' }, configurable: true })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

async function markupFor(mode: Mode): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  if (mode === 'named') client.setQueryData(userKeys.current, USER)
  if (mode === 'nameless') {
    client.setQueryData(userKeys.current, { ...USER, first_name: '', last_name: '' })
  }
  if (mode === 'failed' || mode === 'unreachable') {
    // Failed for real, so the cache lands where an unreachable controlplane
    // leaves it - and carrying an ApiError, because the page reads `kind` off it
    // to tell "the request never arrived" from "the controlplane refused it".
    await client.prefetchQuery({
      queryKey: userKeys.current,
      queryFn: () =>
        Promise.reject(
          mode === 'unreachable'
            ? new ApiError(TRANSPORT_STATUS, TRANSPORT_ERROR_MESSAGE, { kind: 'transport' })
            : new ApiError(500, 'Something went wrong on our end. Please try again.'),
        ),
    })
  }

  return withDocument(() =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <TooltipProvider>
            <View />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>,
    ),
  )
}

async function render(mode: Mode): Promise<string> {
  const markup = await markupFor(mode)

  // A thrown render is an empty string, which contains none of the copy below
  // and would satisfy every `not.toContain` without rendering a page.
  expect(markup.length).toBeGreaterThan(500)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

const FAILED = 'your profile could not be loaded'
const NO_NAME = 'you have not set a name yet'

describe('the account page', () => {
  it('says it is loading, without claiming anything about the profile', async () => {
    const body = await render('pending')

    expect(body).toContain('loading your account')
    expect(body).not.toContain(FAILED)
    // The empty reading, which is the one a pending page is most likely to
    // borrow: two empty name fields look identical in both states.
    expect(body).not.toContain(NO_NAME)
  })

  it('names the controlplane when the read failed, and locks the writes', async () => {
    const body = await render('failed')

    expect(body).toContain(FAILED)
    expect(body).toContain('the request to the controlplane failed')
    expect(body).toContain('editing is disabled')
    expect(body).not.toContain(NO_NAME)
    expect(body).not.toContain('loading your account')
  })

  // The distinction §12's isTransportError bought: "the request did not arrive"
  // and "the controlplane refused it" are two different things to check next.
  it('distinguishes an unreachable controlplane from one that answered badly', async () => {
    const unreachable = await render('unreachable')
    const refused = await render('failed')

    expect(unreachable).toContain('did not arrive')
    expect(refused).toContain('the request to the controlplane failed')
    expect(unreachable).not.toBe(refused)
  })

  // The form is what makes a failed read dangerous here rather than merely
  // unhelpful: it is a PATCH built from fields this query populates.
  it('disables the name fields and the submit while the profile is unknown', async () => {
    const nameInputs = (markup: string) =>
      (markup.match(/<input[^>]*>/g) ?? []).filter((input) =>
        /name="(first|last)_name"/.test(input),
      )
    // The attribute, not the substring: every one of these elements carries
    // `disabled:pointer-events-none` in its class list, so a bare
    // `includes('disabled')` is true of an input nobody disabled - which is how
    // the first version of this test passed against an editable form.
    const isDisabled = (element: string) => / disabled=""/.test(element)

    // Answered: two real fields, neither disabled, and a submit that unlocks
    // once something changes. This is the control the two assertions below are
    // measured against - without it, a page that rendered no form at all would
    // satisfy both of them.
    const answered = await markupFor('named')
    expect(nameInputs(answered)).toHaveLength(2)
    expect(nameInputs(answered).some(isDisabled)).toBe(false)

    // Pending: no input exists yet. The field is its label over a skeleton, so
    // there is nothing to type into and nothing claiming the name is empty.
    const pending = await markupFor('pending')
    expect(nameInputs(pending)).toHaveLength(0)
    expect(pending).toMatch(/data-slot="skeleton"/)

    // Failed: the fields are there and disabled, which is the point - an
    // editable form over a profile the console never read submits '' as a name.
    const failed = await markupFor('failed')
    expect(nameInputs(failed)).toHaveLength(2)
    expect(nameInputs(failed).every(isDisabled)).toBe(true)

    // The submit too, though it is the weaker half: it is locked by `isDirty`
    // as well, so an answered page's button is also disabled - correctly, since
    // nothing has changed yet.
    for (const markup of [pending, failed]) {
      expect(markup).toMatch(/<button[^>]* disabled=""[^>]*>update</)
    }
  })

  it('offers the empty reading only when the profile really has no name', async () => {
    const nameless = await render('nameless')
    const named = await render('named')

    expect(nameless).toContain(NO_NAME)
    expect(nameless).not.toContain(FAILED)
    expect(named).not.toContain(NO_NAME)
  })

  it('renders the profile it was answered with', async () => {
    const body = await render('named')

    expect(body).toContain('Levi.van.Noort@Example.COM')
    expect(body).toContain('GitHub')
    expect(body).toContain('owner')
    expect(body).not.toContain(FAILED)
    expect(body).not.toContain('loading your account')
  })

  // index.css lowercases the console's chrome and deliberately not its data,
  // with this page's own person as the worked example ("Levi van Noort" read
  // back as "levi van noort"). Nothing here may be re-cased: not the address,
  // not the provider, not the organisation id, and not the role - which sits in
  // a Badge, one of the lowercasing selectors, and is covered by RoleBadge.
  it('keeps every value it was given in the case it was given', async () => {
    const markup = await markupFor('named')

    expect(markup).toMatch(/data-verbatim[^>]*>Levi\.van\.Noort@Example\.COM</)
    expect(markup).toMatch(/data-verbatim[^>]*>GitHub</)
    expect(markup).toMatch(
      /data-slot="badge"[^>]*data-verbatim|data-verbatim[^>]*data-slot="badge"/,
    )
    // The initials behind the avatar are derived from the name and land inside
    // chrome the shell lowercases; UserAvatar carries the attribute for them.
    expect(markup).toMatch(/data-slot="avatar"[^>]*data-verbatim/)
  })

  // §1's "0 vs —": a failed read must not answer a question it was never told
  // the answer to. An empty cell beside "provider" reads as an account without
  // one, and an em dash is the console saying it does not know.
  it('renders an em dash rather than a blank for a value it could not read', async () => {
    const failed = await render('failed')
    const named = await render('named')

    expect(failed).toContain('—')
    expect(named).not.toContain('—')
  })

  // Both write buttons sit over the one mutation, and their labels are the only
  // thing that distinguishes them. Nothing here can drive a click, so what is
  // testable is that the idle labels name what they act on: "change" and
  // "remove" alone, with the noun hidden in an sr-only span, was an accessible
  // name assembled out of two nodes for the sake of a shorter button.
  it('names what the picture buttons act on', async () => {
    const body = await render('named')

    expect(body).toContain('change picture')
    expect(body).toContain('png, jpeg, webp or gif, up to 20 mb')
  })
})

describe('the account page controls', () => {
  // A retry in place of "reload": the read backs every card on the page.
  it('offers a retry only when the read failed', async () => {
    expect(await render('failed')).toContain('try again')
    expect(await render('unreachable')).toContain('try again')
    expect(await render('named')).not.toContain('try again')
    expect(await render('pending')).not.toContain('try again')
  })

  // The date goes through the shared DateTooltip, so it carries a machine
  // readable instant like every other date in the console.
  it('pairs the join date with its exact instant', async () => {
    expect(await render('named')).toContain('joined')
    expect(await markupFor('named')).toMatch(/<time[^>]*dateTime="2026-03-04T09:00:00Z"/i)
  })
})
