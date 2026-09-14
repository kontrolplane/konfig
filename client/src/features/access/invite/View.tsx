import { useRef } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, isApiError, isTransportError } from '@/lib/api'
import type { Account, Invitation } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { invitationPreviewQuery } from '@/features/access/invitations'
import { subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DateTooltip } from '@/components/DateTooltip'
import { Logo } from '@/components/Logo'

// The page's body copy, and the one place in the console where `subtextClass`'s
// `text-ui` step is the wrong one. Every other call site is a caption beside
// data; here the paragraph *is* the page - it is what somebody with no account
// reads to decide whether to join - set on a 24rem measure with nothing else
// competing for it. Composed off subtextClass rather than written out as
// `text-sm text-muted-foreground`, which is exactly the fork §12 names, so the
// colour still resolves in one place.
const NOTE = cn(subtextClass, 'text-sm leading-relaxed break-words')

// Reached from a link in an email, so this renders outside the app shell: there
// is no sidebar <main> above it to be the page's landmark, and no chrome naming
// the product either. Both are on the page itself, the way /login does it: the
// mark is the only clue the visitor has that the link led where it claimed.
//
// `max-w-sm` is the measure, and this is the one shape in the console that is
// deliberately not wide: a centred column of prose at 2560px is unreadable, and
// /login already sets this width for the same reason.
function InvitePanel({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <main className="flex min-h-svh items-center justify-center p-4 md:p-6">
      <div className="flex w-full max-w-sm min-w-0 flex-col items-center gap-8 text-center">
        <Logo className="text-2xl" />
        {/* aria-busy sits on the container whose content is being swapped, not
            on the skeletons inside it (§2). */}
        <div className="flex w-full min-w-0 flex-col items-center gap-4" aria-busy={busy}>
          {children}
        </div>
      </div>
    </main>
  )
}

// One heading style for every state, so whichever of them the link lands on
// carries the page's single h1. `break-words` because an organisation name is
// operator-supplied and can be one long unbroken token.
function InviteTitle({ children }: { children: ReactNode }) {
  return <h1 className="text-xl font-semibold break-words">{children}</h1>
}

// The organisation the visitor is being asked to join, named in every reading
// that has an invitation to name.
//
// `data-verbatim` on the name and not on the sentence around it: index.css
// lowercases every h1, and §4's motivating case is a person's name surviving
// that ("Levi van Noort" reaching the page as "levi van noort"). The equivalent
// here is an organisation's own name on the first page of the product a new
// colleague ever sees - "Acme GmbH" arriving as "acme gmbh". The stand-in stays
// outside the wrapper, because "an organisation" is copy we wrote and belongs
// in the page's lowercase voice.
function OrganisationName({ invitation }: { invitation: Invitation }) {
  const name = invitation.organisation_name
  return name ? <span data-verbatim>{name}</span> : <>an organisation</>
}

// A live invitation expires in the future, which relativeTime() (and so
// DateTooltip) can only phrase as the past ("3d ago"), so the absolute date is
// the honest form here. The instant still travels with it, per the date-tooltip
// rule: dateTime for machines, the hidden copy for screen readers, the tooltip
// for anyone hovering to check which timezone that date is in.
function ExpiresAt({ date }: { date: string }) {
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return null
  const absolute = parsed.toLocaleString()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={date} className={subtextClass}>
          the link expires <span data-verbatim>{parsed.toLocaleDateString()}</span>
          <span className="sr-only"> ({absolute})</span>
        </time>
      </TooltipTrigger>
      {/* data-verbatim because `tooltip-content` is one of index.css's
          lowercasing selectors and a formatted timestamp is data, not our copy:
          "Sep 14" arriving as "sep 14" is the console misreporting what it was
          told. DateTooltip already carries this on both of its nodes. */}
      <TooltipContent data-verbatim>{absolute}</TooltipContent>
    </Tooltip>
  )
}

// The readings this page can produce, as a closed set.
//
// Written as one union resolved by one pure function, because the states a
// token has *are* this page - there is no table and no chrome, so a collapsed
// state is the whole screen being wrong. It was four overlapping `&&` blocks
// reading five booleans, and it collapsed twice over: the three dead ends a
// visitor can act differently on (expired, revoked, already used) shared one
// "no longer valid" line, and an unreachable controlplane read as a bad link -
// which sends a new colleague back to whoever invited them for a replacement
// that was never needed.
//
// `unrecognised` exists because InvitationStatus is the console's own narrowing
// of a Go `string` column (lib/api/types.ts says so), so TypeScript believes
// the four statuses are exhaustive and the wire does not.
type InviteReading =
  | { kind: 'loading' }
  | { kind: 'unreachable' }
  | { kind: 'not-found' }
  | { kind: 'unreadable'; message: string }
  | { kind: 'joinable'; invitation: Invitation }
  | { kind: 'expired'; invitation: Invitation }
  | { kind: 'accepted'; invitation: Invitation }
  | { kind: 'revoked'; invitation: Invitation }
  | { kind: 'unrecognised'; invitation: Invitation; status: string }
  | { kind: 'joined'; invitation: Invitation }

function readInvitation(state: {
  invitation: Invitation | undefined
  isPending: boolean
  isError: boolean
  error: unknown
  joined: boolean
  now: number
}): InviteReading {
  const { invitation, isPending, isError, error, joined, now } = state

  // Ahead of the pending check on purpose: a successful accept clears the query
  // cache, so the preview this component observes drops back to pending on the
  // way out and the page would flash a skeleton - or worse, refetch and render
  // "already accepted" - over the success. What the controlplane has just
  // confirmed outranks what the cache is in the middle of losing.
  if (joined && invitation) return { kind: 'joined', invitation }

  if (isPending) return { kind: 'loading' }

  // §1's order, with the distinction §12's `isTransportError` finally makes
  // available. A 404 is the controlplane saying this token is not an invitation
  // it holds; a transport failure means nothing was asked and nothing about the
  // token is known. Both used to read as "the request failed" or, worse, as a
  // bad link: a visitor whose controlplane was merely down was told their link
  // was no good, and a visitor with a link their mail client had cut in half
  // was told to reload.
  //
  // Before `data`, per §1: a preview the controlplane will no longer confirm is
  // not something to put an accept button under, and this query does not poll,
  // so the only way to hold both is a refetch that failed.
  if (isError) {
    if (isTransportError(error)) return { kind: 'unreachable' }
    if (isApiError(error) && error.status === 404) return { kind: 'not-found' }
    // Verbatim: lib/api already replaces a 5xx body with a generic line and
    // hands a 4xx one through untouched, so whatever is here is either our
    // sentence or the controlplane's, and re-wording it would throw away the
    // only specific thing on the page (§7).
    return { kind: 'unreadable', message: isApiError(error) ? error.message : '' }
  }

  // Not pending, not an error, and still nothing. Not reachable for an enabled
  // query, but the union is total and the alternative is a `!` on the one page
  // in the console that renders for somebody who has never used the product:
  // a throw here is a blank page as their first impression.
  if (!invitation) return { kind: 'loading' }

  // Read as a plain string, because that is what the wire sends; the union is
  // this console's narrowing and cannot keep a status it has not heard of out.
  const status: string = invitation.status

  // `accepted` and `revoked` are facts the controlplane recorded; expiry is a
  // clock reading, so the facts are checked first. A row accepted last month
  // that has since passed its expires_at is still "already accepted", and that
  // is the reading with a next step the visitor can take (sign in). Calling it
  // expired sends them to ask for a replacement link for an account they
  // already have.
  if (status === 'accepted') return { kind: 'accepted', invitation }
  if (status === 'revoked') return { kind: 'revoked', invitation }

  // Expiry is read from the timestamp as well as the status, because an emailed
  // link can sit unread for weeks and the controlplane only stamps `expired`
  // when something touches the row: a still-`pending` lapsed link would
  // otherwise offer an accept button whose failure the visitor can do nothing
  // about. An unparseable expires_at is NaN and every comparison against NaN is
  // false, so a timestamp this code cannot read leaves the invitation joinable
  // rather than expiring every invitation the controlplane sends.
  const expiresAt = new Date(invitation.expires_at).getTime()
  if (status === 'expired' || expiresAt < now) return { kind: 'expired', invitation }

  if (status === 'pending') return { kind: 'joinable', invitation }

  // Anything else has to land here and never in `joinable`: rendering an
  // unknown status as pending puts an accept button in front of somebody that
  // cannot work, and its failure arrives after they have already decided to
  // join.
  return { kind: 'unrecognised', invitation, status }
}

// Whether the invitation names somebody other than whoever is signed in.
//
// Accepting acts on the holder of the cookie, not on the address in the
// invitation, which is worth saying when the two differ: an operator who
// forwarded a colleague's link would otherwise move their own account instead.
//
// Compared lowercased because neither side preserves the case of an address
// reliably, and guarded on the type because this is the page that renders above
// the session - a non-string `email` from an older controlplane build would
// throw on `.toLowerCase()`, and that throw is the first thing a new colleague
// would see of the product.
function addressedElsewhere(invitation: Invitation, account: Account): boolean {
  const invited = typeof invitation.email === 'string' ? invitation.email : ''
  const signedIn = typeof account.email === 'string' ? account.email : ''
  if (!invited || !signedIn) return false
  return invited.toLowerCase() !== signedIn.toLowerCase()
}

// §1 pending, in the shape of what replaces it: a title, a line of prose and a
// control. One `role="status"` for the surface rather than one per bar, and the
// bars are `aria-hidden` by Skeleton's own default (§12), so passing it here
// would only be fighting the primitive.
function Loading() {
  return (
    <>
      {/* The real heading arrives with the preview; without this the page has
          no h1 to land on for however long the request takes. */}
      <h1 className="sr-only">invitation</h1>
      <div role="status">
        <span className="sr-only">loading invitation</span>
      </div>
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-4 w-56" />
      <Skeleton className="h-9 w-40" />
    </>
  )
}

// A retry, not a "reload the page" instruction. A controlplane that comes up a
// second after the console loaded is the ordinary case on a fresh deployment,
// and `components/login-form.tsx` offers the same button on the other page a
// signed-out visitor can land on.
function TryAgain({ retry, retrying }: { retry: () => void; retrying: boolean }) {
  return (
    <Button variant="outline" onClick={retry} disabled={retrying} aria-busy={retrying}>
      {retrying ? 'retrying…' : 'try again'}
    </Button>
  )
}

// Each dead end gets its own words, its own badge and its own next step, because
// the next step is what differs: sign in as usual, or go back to whoever
// invited you. A shared "this invitation is no longer valid" told the visitor
// which of those to do in none of the three cases.
//
// Not a live region: these are here on arrival and are content to navigate, not
// an announcement (§2).
function DeadEnd({
  invitation,
  badge,
  variant,
  children,
}: {
  invitation: Invitation
  badge: ReactNode
  variant: 'warning' | 'success' | 'error' | 'secondary'
  children: ReactNode
}) {
  return (
    <>
      <InviteTitle>
        invitation to <OrganisationName invitation={invitation} />
      </InviteTitle>
      {/* `shape="block"`, because one of the four things that reach this slot is
          the controlplane's own status word (see the `unrecognised` reading). A
          pill is `w-fit` at max-content and nowrap, and
          `pending_domain_verification_by_the_identity_provider` rendered as a
          ~480px chip in a `max-w-sm` column: it burst the page's only measure in
          both directions, and at 360px it leaves the page. The cap is the
          column, so it is `max-w-full` here and not a fixed length - unlike the
          table badges, this parent has a definite width. Our own three words
          ("expired", "accepted", "revoked") wrap nowhere.

          `wrap-anywhere` is what makes that cap bind, and `shape="block"` on
          its own did not: the `break-words` it brings is
          `overflow-wrap: break-word`, which breaks a word once the line box is
          narrower than it but does *not* count that as a min-content break
          opportunity. A badge is `w-fit`, so it sizes to min-content first and
          the line box is never narrower than the word. Re-rendered at 360px
          the chip still crossed the page container by ~80px.
          `overflow-wrap: anywhere` is the value whose breaks do count towards
          min-content, so fit-content collapses to the column and the status
          wraps inside it. */}
      <Badge shape="block" variant={variant} className="wrap-anywhere">
        {badge}
      </Badge>
      <p className={NOTE}>{children}</p>
    </>
  )
}

// The accept control and everything the visitor needs before pressing it.
//
// Split out so the signed-in and signed-out halves of the joinable state are
// two readings rather than a ternary inside a ternary: signed out, the only
// honest next step is sign-in, and the invitation has to survive that round
// trip.
function AcceptPanel({
  invitation,
  account,
  pending,
  failure,
  onAccept,
  onCancel,
}: {
  invitation: Invitation
  account: Account
  pending: boolean
  failure: string | null
  onAccept: () => void
  onCancel: () => void
}) {
  return (
    <>
      {/* Accepting is a move, not an addition: the cookie is re-minted for the
          new org and every org-scoped cache is dropped, so name what the
          operator stops seeing rather than just the org they leave. */}
      <p className={cn(subtextClass, 'leading-relaxed')}>
        accepting moves your account into <OrganisationName invitation={invitation} />. you leave
        the organisation you are in now, and the agents, config and events you can see change with
        it.
      </p>
      {addressedElsewhere(invitation, account) && (
        <p className={cn(subtextClass, 'leading-relaxed break-words')}>
          this invitation was sent to{' '}
          <span data-verbatim className="text-foreground">
            {invitation.email}
          </span>
          , and you are signed in as{' '}
          <span data-verbatim className="text-foreground">
            {account.email}
          </span>
          .
        </p>
      )}
      <ExpiresAt date={invitation.expires_at} />
      {/* Announced, not just shown: the message appears in response to the
          button and would otherwise be silent to a screen reader. It stays on
          the page rather than going to a toast, deliberately - a toast that
          dismisses itself takes with it the only explanation of why the one
          action on this page did not work, and §2's toast exception is written
          for a surface the operator can navigate back to. `data-verbatim`
          because the sentence is the controlplane's, not ours. */}
      {failure && (
        <p role="alert" data-verbatim className="text-sm break-words text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        {/* Locked while the accept is in flight: navigating away mid-request
            leaves the visitor in whichever org the controlplane settles on, with
            no way to tell which. */}
        <Button variant="outline" disabled={pending} onClick={onCancel}>
          cancel
        </Button>
        <Button onClick={onAccept} disabled={pending} aria-busy={pending}>
          {pending ? 'accepting…' : 'accept invitation'}
        </Button>
      </div>
    </>
  )
}

// View renders one invitation by token, for a visitor who may not be signed in.
//
// Nothing here may bounce that visitor to /login before they have read the
// invitation: `lib/api`'s PUBLIC_PATHS carve-out covers `/invitations/`, and
// both requests this page makes - `preview` at `/invitations/{token}` and
// `accept` at `/invitations/{token}/accept` - sit under that prefix, so a 401
// on either renders here instead of clearing the cookie and navigating. Adding
// a read to this page means checking that again; a signed-out person landing on
// a sign-in form they cannot complete is this page's worst failure.
export function View() {
  const { token } = useParams({ from: '/invite/$token' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account, refresh } = useAuth()

  const preview = useQuery(invitationPreviewQuery(token))

  // Two clicks landing in the same frame both beat the re-render that disables
  // the button, and the second posts a second accept. `accept.isPending` cannot
  // be the guard - it is already true by the time an onClick that reads it
  // runs - so the ref is, the same way `components/login-form.tsx` guards the
  // sign-in submit. Worth it here because accepting twice is not a harmless
  // duplicate: it re-mints the session cookie and moves the account.
  const inFlight = useRef(false)

  const accept = useMutation({
    mutationFn: () => api.invitations.accept(token),
    onSuccess: () => {
      refresh() // the cookie was re-minted with the new org
      queryClient.clear() // drop org-scoped caches from the old org
      void navigate({ to: '/' })
      // inFlight is deliberately left set: the page is on its way out, and a
      // button that re-enables itself mid-navigation is a second accept
      // waiting to happen.
    },
    onError: () => {
      inFlight.current = false
    },
  })

  function onAccept() {
    if (inFlight.current) return
    inFlight.current = true
    accept.mutate()
  }

  const reading = readInvitation({
    invitation: preview.data,
    isPending: preview.isPending,
    isError: preview.isError,
    error: preview.error,
    joined: accept.isSuccess,
    now: Date.now(),
  })

  // Where sign-in has to come back to. The token *is* the invitation, so a
  // sign-in that drops it strands the visitor on the dashboard of an
  // organisation they have not joined, with the only copy of the link in an
  // email they now have to go and find again. `loginRoute.validateSearch`
  // narrows this through `safeRedirect` before anything trusts it, and
  // encodeURIComponent keeps a token holding a slash from producing the
  // protocol-relative "//" that check (correctly) rejects.
  const returnTo = `/invite/${encodeURIComponent(token)}`

  const retry = () => void preview.refetch()
  const failure = accept.isError
    ? isApiError(accept.error)
      ? accept.error.message
      : 'could not accept invitation'
    : null

  // A switch over the discriminant rather than a stack of `&&` blocks, so the
  // readings are exclusive by construction. The old form could render an error
  // panel and a stale preview together, which on this page means two h1s and
  // two contradictory next steps on a screen that has room for one.
  function renderReading(): ReactNode {
    switch (reading.kind) {
      case 'loading':
        return <Loading />

      // Nothing is known about the token, because nothing was asked. The copy
      // must not blame the link.
      case 'unreachable':
        return (
          <>
            <InviteTitle>could not reach the controlplane</InviteTitle>
            <p className={NOTE}>
              the request never left, so nothing is known about this invitation yet - the link may
              be perfectly good. the controlplane may be down, or this console may be pointed at the
              wrong address.
            </p>
            <TryAgain retry={retry} retrying={preview.isFetching} />
          </>
        )

      // The controlplane answered, and could not be read. Separate from the
      // case above because there is a sentence to show, and separate from a 404
      // because the token has not been ruled out.
      case 'unreadable':
        return (
          <>
            <InviteTitle>could not load invitation</InviteTitle>
            <p className={NOTE}>
              the controlplane answered, but not with an invitation this page could read.
            </p>
            {reading.message && (
              <p data-verbatim className={cn(NOTE, 'text-foreground')}>
                {reading.message}
              </p>
            )}
            <TryAgain retry={retry} retrying={preview.isFetching} />
          </>
        )

      // A 404, and the only reading that is about the link itself. It names the
      // two causes it actually knows - a link that did not survive the trip, and
      // an invitation that was deleted - and not revocation, which has its own
      // status and its own reading below (§4: never invent a cause).
      case 'not-found':
        return (
          <>
            <InviteTitle>invitation not found</InviteTitle>
            <p className={NOTE}>
              this link does not match an invitation the controlplane holds. check it against the
              one you were sent - mail clients cut long links in half - or ask whoever invited you
              to send a new one.
            </p>
          </>
        )

      // Held between a successful accept and the navigation it triggered, so
      // the page does not flash a skeleton or a stale "already accepted" over
      // the one moment the visitor is waiting on.
      case 'joined':
        return (
          <>
            <InviteTitle>
              welcome to <OrganisationName invitation={reading.invitation} />
            </InviteTitle>
            <p className={NOTE}>taking you to the console.</p>
          </>
        )

      case 'expired': {
        const { invitation } = reading
        const parsed = new Date(invitation.expires_at)
        return (
          <DeadEnd invitation={invitation} variant="warning" badge="expired">
            {Number.isNaN(parsed.getTime()) ? (
              'this invitation has expired.'
            ) : (
              <>
                this invitation expired <DateTooltip date={invitation.expires_at} />.
              </>
            )}{' '}
            ask whoever invited you to send a new link.
          </DeadEnd>
        )
      }

      // The one dead end with something to do, so it gets a control rather than
      // an instruction: the account already exists.
      case 'accepted':
        return (
          <>
            <DeadEnd invitation={reading.invitation} variant="success" badge="accepted">
              this invitation has already been accepted, so the link has nothing left to do. if that
              was you, signing in as usual lands you in the organisation.
            </DeadEnd>
            <Button asChild variant="outline">
              <Link to="/login">sign in</Link>
            </Button>
          </>
        )

      case 'revoked':
        return (
          <DeadEnd invitation={reading.invitation} variant="error" badge="revoked">
            whoever invited you cancelled this invitation, so the link stopped working. ask them to
            send a new one.
          </DeadEnd>
        )

      // A status this build has not been told about. It says so rather than
      // guessing, because the two guesses available - "valid" and "no longer
      // valid" - are an accept button that cannot work and a dead end that may
      // not be one. `data-verbatim` on the badge: the status is the
      // controlplane's word, and `badge` is a lowercasing selector.
      case 'unrecognised':
        return (
          <DeadEnd
            invitation={reading.invitation}
            variant="secondary"
            badge={<span data-verbatim>{reading.status}</span>}
          >
            the controlplane reports this invitation in a state this console does not recognise, so
            it cannot say whether the link still works. ask whoever invited you to check it, or to
            send a new one.
          </DeadEnd>
        )

      case 'joinable': {
        const { invitation } = reading
        return (
          <>
            <div className="space-y-1">
              <InviteTitle>
                join <OrganisationName invitation={invitation} />
              </InviteTitle>
              <p className={cn(subtextClass, 'text-sm break-words')}>
                you've been invited as {invitation.role}
                {invitation.team_name ? <> on team {invitation.team_name}</> : null}.
              </p>
            </div>

            {account ? (
              <AcceptPanel
                invitation={invitation}
                account={account}
                pending={accept.isPending}
                failure={failure}
                onAccept={onAccept}
                onCancel={() => void navigate({ to: '/' })}
              />
            ) : (
              <>
                <p className={NOTE}>sign in to accept this invitation.</p>
                <ExpiresAt date={invitation.expires_at} />
                {/* The token travels with the sign-in. Without `search` this
                    link went to a bare /login, and whatever happened after it
                    the invitation was gone: the visitor landed somewhere with
                    no memory of the link that brought them. */}
                <Button asChild>
                  <Link to="/login" search={{ redirect: returnTo }}>
                    sign in
                  </Link>
                </Button>
              </>
            )}
          </>
        )
      }
    }
  }

  return <InvitePanel busy={reading.kind === 'loading'}>{renderReading()}</InvitePanel>
}
