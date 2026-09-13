import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '@/lib/api'
import type { Invitation } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { invitationPreviewQuery } from '@/features/access/invitations'
import { ExpiresAt } from '@/features/access/components/ExpiresAt'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DateTooltip } from '@/components/DateTooltip'
import { Logo } from '@/components/Logo'
import { rememberAfterLogin } from './return-path'

// Reached from a link in an email, so this renders outside the app shell: there
// is no sidebar <main> above it to be the page's landmark, and no chrome naming
// the product either. Both are on the page itself, the way /login does it: the
// mark is the only clue the visitor has that the link led where it claimed.
function InvitePanel({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-svh items-center justify-center p-4 md:p-6">
      <div className="flex w-full max-w-sm flex-col items-center gap-8 text-center">
        <Logo className="text-2xl" />
        <div className="flex w-full flex-col items-center gap-4">{children}</div>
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

// Each dead end gets its own words and its own hue. A single "no longer valid"
// covered three unrelated situations, and the visitor could not tell whether
// they had already joined, someone had pulled the link, or it had simply rotted
// in their inbox; only the last two are worth asking for a new link over.
function ClosedNotice({ invitation, expired }: { invitation: Invitation; expired: boolean }) {
  const expiresAt = new Date(invitation.expires_at)

  if (expired) {
    return (
      <>
        <Badge variant="warning">expired</Badge>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {Number.isNaN(expiresAt.getTime()) ? (
            'this invitation has expired.'
          ) : (
            <>
              this invitation expired <DateTooltip date={invitation.expires_at} />.
            </>
          )}{' '}
          ask whoever invited you to send a new link.
        </p>
      </>
    )
  }

  if (invitation.status === 'accepted') {
    return (
      <>
        <Badge variant="success">accepted</Badge>
        <p className="text-sm leading-relaxed text-muted-foreground">
          this invitation has already been accepted, so the link has nothing left to do. if that was
          you, signing in as usual lands you in the organisation.
        </p>
      </>
    )
  }

  if (invitation.status === 'revoked') {
    return (
      <>
        <Badge variant="error">revoked</Badge>
        <p className="text-sm leading-relaxed text-muted-foreground">
          this invitation was revoked, so the link stopped working. ask whoever invited you to send
          a new one.
        </p>
      </>
    )
  }

  return (
    <>
      <Badge variant="secondary">{invitation.status}</Badge>
      <p className="text-sm leading-relaxed text-muted-foreground">
        this invitation is no longer valid.
      </p>
    </>
  )
}

// View renders one invitation by token, for a visitor who may not be signed in.
//
// A 404 means the token is not an invitation the controlplane knows; anything
// else means the request itself did not land. Telling a visitor their link is
// bad when the controlplane was merely unreachable sends them back to whoever
// invited them for a replacement that was never needed.
//
// Expiry is read from the timestamp rather than the status, because an emailed
// link can sit unread for weeks and the controlplane only stamps `expired` when
// something touches the row: a still-`pending` lapsed link would otherwise
// offer an accept button whose failure the visitor can do nothing about. The
// invitation names an email but accepting acts on whoever holds the cookie,
// which is worth stating when those differ - an operator who forwarded a
// colleague's link would otherwise move their own account instead.
export function View() {
  const { token } = useParams({ from: '/invite/$token' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account, refresh } = useAuth()

  const { data: invitation, isLoading, isError, error } = useQuery(invitationPreviewQuery(token))

  const accept = useMutation({
    mutationFn: () => api.invitations.accept(token),
    onSuccess: () => {
      refresh() // the cookie was re-minted with the new org
      queryClient.clear() // drop org-scoped caches from the old org
      navigate({ to: '/' })
    },
  })

  const unknownToken = error instanceof ApiError && error.status === 404

  const expired =
    !!invitation &&
    (invitation.status === 'expired' || new Date(invitation.expires_at).getTime() < Date.now())
  const joinable = !!invitation && invitation.status === 'pending' && !expired
  const organisation = invitation?.organisation_name || 'an organisation'

  const addressedElsewhere =
    !!invitation &&
    !!account &&
    invitation.email !== '' &&
    invitation.email.toLowerCase() !== account.email.toLowerCase()

  return (
    <InvitePanel>
      {isLoading && (
        <>
          {/* The real heading arrives with the preview; without this the page has
              no h1 to land on for however long the request takes. */}
          <h1 className="sr-only">invitation</h1>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-9 w-40" />
        </>
      )}

      {isError && (
        <>
          <InviteTitle>
            {unknownToken ? 'invitation not found' : 'could not load invitation'}
          </InviteTitle>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {unknownToken
              ? 'this link does not match an invitation. it may have been revoked, or the link may have arrived cut short; ask whoever invited you to send a new one.'
              : 'the request to the controlplane failed. reload to try again.'}
          </p>
        </>
      )}

      {invitation && !joinable && (
        <>
          <InviteTitle>invitation to {organisation}</InviteTitle>
          <ClosedNotice invitation={invitation} expired={expired} />
        </>
      )}

      {invitation && joinable && (
        <>
          <div className="space-y-1">
            <InviteTitle>join {organisation}</InviteTitle>
            <p className="text-sm text-muted-foreground">
              you've been invited as {invitation.role}
              {invitation.team_name ? ` on team ${invitation.team_name}` : ''}.
            </p>
          </div>

          {account ? (
            <>
              {/* Accepting is a move, not an addition: the cookie is re-minted
                  for the new org and every org-scoped cache is dropped, so name
                  what the operator stops seeing rather than just the org they
                  leave. */}
              <p className="text-ui leading-relaxed text-muted-foreground">
                accepting moves your account into {organisation}. you leave the organisation you are
                in now, and the agents, config and events you can see change with it.
              </p>
              {addressedElsewhere && (
                <p className="text-ui leading-relaxed break-words text-muted-foreground">
                  this invitation was sent to{' '}
                  <span className="text-foreground">{invitation.email}</span>, and you are signed in
                  as <span className="text-foreground">{account.email}</span>.
                </p>
              )}
              <ExpiresAt date={invitation.expires_at} />
              {/* Announced, not just shown: the message appears in response to the
                  button and would otherwise be silent to a screen reader. */}
              {accept.isError && (
                <p role="alert" className="text-sm break-words text-destructive">
                  {accept.error instanceof Error
                    ? accept.error.message
                    : 'could not accept invitation'}
                </p>
              )}
              <div className="flex gap-2">
                {/* Locked while the accept is in flight: navigating away
                    mid-request leaves the visitor in whichever org the
                    controlplane settles on, with no way to tell which. */}
                <Button
                  variant="outline"
                  disabled={accept.isPending}
                  onClick={() => navigate({ to: '/' })}
                >
                  cancel
                </Button>
                {/* Confirmed, because this is the most destructive thing a
                    signed-in account can do to itself and it used to happen on
                    one click. The cookie is re-minted for the new organisation
                    and every org-scoped cache is dropped: getting back in means
                    somebody in the old organisation issuing a fresh invitation,
                    and if that organisation had exactly one owner and this is
                    them, there is nobody left who can. Removing a single member
                    - a strictly smaller act - has always had a dialog. The prose
                    above still says what happens, because a dialog the operator
                    has already decided to open is read less carefully than the
                    page they were reading anyway. */}
                <ConfirmDialog
                  title={`join ${organisation}`}
                  description={
                    <>
                      this moves your account into <strong>{organisation}</strong>. you leave the
                      organisation you are in now - the console has no name for it beyond its id,{' '}
                      <span className="font-mono text-2xs">{account.organisation_id}</span> - and
                      lose sight of its agents, config, values and events. only a fresh invitation
                      from someone still in it can bring you back.
                    </>
                  }
                  confirmLabel={accept.isPending ? 'accepting…' : 'accept and move'}
                  // Swallowed on purpose: the rejection is already rendered by
                  // the role="alert" line above, and letting it escape would
                  // hold the dialog open over the one thing explaining the
                  // failure.
                  onConfirm={() => accept.mutateAsync().catch(() => {})}
                  trigger={
                    <Button disabled={accept.isPending}>
                      {accept.isPending ? 'accepting…' : 'accept invitation'}
                    </Button>
                  }
                />
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">sign in to accept this invitation.</p>
              <ExpiresAt date={invitation.expires_at} />
              {/* The invitation is remembered before leaving, and spent by the
                  app route's beforeLoad on the way back in. Without it, signing
                  in from here threw the invitation away: both doors land on '/',
                  and the visitor - who is signed out, so this is the only thing
                  this page can offer them - ended up on some other
                  organisation's dashboard with the link gone. */}
              <Button asChild>
                <Link to="/login" onClick={() => rememberAfterLogin(`/invite/${token}`)}>
                  sign in
                </Link>
              </Button>
            </>
          )}
        </>
      )}
    </InvitePanel>
  )
}
