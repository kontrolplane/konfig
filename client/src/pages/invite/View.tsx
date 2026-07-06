import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { invitationPreviewQuery } from '@/lib/queries/invitations'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function View() {
  const { token } = useParams({ from: '/invite/$token' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account, refresh } = useAuth()

  const { data: invitation, isLoading, isError } = useQuery(invitationPreviewQuery(token))

  const accept = useMutation({
    mutationFn: () => api.invitations.accept(token),
    onSuccess: () => {
      refresh() // the cookie was re-minted with the new org
      queryClient.clear() // drop org-scoped caches from the old org
      navigate({ to: '/' })
    },
  })

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 p-6 text-center">
      {isLoading && (
        <div className="flex w-full max-w-xs flex-col items-center gap-3">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-9 w-40" />
        </div>
      )}
      {isError && <p className="text-muted-foreground">this invitation could not be found.</p>}
      {invitation && invitation.status !== 'pending' && (
        <p className="text-muted-foreground">this invitation is no longer valid.</p>
      )}
      {invitation && invitation.status === 'pending' && (
        <>
          <div className="space-y-1">
            <h1 className="text-xl font-semibold">
              join {invitation.organisation_name || 'an organisation'}
            </h1>
            <p className="text-sm text-muted-foreground">
              you've been invited as {invitation.role}
              {invitation.team_name ? ` on team ${invitation.team_name}` : ''}.
            </p>
          </div>

          {account ? (
            <>
              <p className="text-xs text-muted-foreground">
                accepting moves you out of your current organisation.
              </p>
              {accept.isError && (
                <p className="text-sm text-destructive">
                  {accept.error instanceof Error
                    ? accept.error.message
                    : 'could not accept invitation'}
                </p>
              )}
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => navigate({ to: '/' })}>
                  cancel
                </Button>
                <Button onClick={() => accept.mutate()} disabled={accept.isPending}>
                  accept invitation
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                sign in to accept this invitation.
              </p>
              <Button asChild>
                <Link to="/login">sign in</Link>
              </Button>
            </>
          )}
        </>
      )}
    </div>
  )
}
