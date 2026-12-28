import { useEffect } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, FolderGit2, Layers, Loader2, RefreshCw, Server } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api } from '@/lib/api'
import { fileKeys } from '@/features/files/queries'
import { sourceGitQuery } from '@/features/source/queries'
import { redactedRepo, syncFailureMessage, syncOutcomeMessage } from '@/features/source/repo'
import { PageHeader } from '@/components/PageHeader'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DetailColumns, DetailError, DetailSection } from '@/components/Detail'
import { ConnectSource } from '@/features/source/components/ConnectSource'
import { Inventory } from '@/features/source/components/Inventory'
import { PlanPanel } from '@/features/source/components/PlanPanel'
import { RepositoryCard } from '@/features/source/components/RepositoryCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

// The sync's mutation key. A key rather than the default anonymous mutation so
// the in-flight state can be read back out of the MutationCache by anything
// that mounts this page - see `syncing` below. It is a mutation key and not a
// query key: nothing invalidates by it, so it is not part of the prefix
// contract features/query-keys.test.ts holds the read keys to.
const SYNC_MUTATION = ['git-source', 'sync'] as const

// The git source is the root of an organisation's configuration: konfig.hcl in
// the repo declares every profile, value, module, reactor, schedule, and
// orchestration, and the repo's files/ directory fills the artifact store. This
// page is where that repository is linked, synced, and (for private repos)
// authorised via a GitHub App.
// The GitHub App round-trip returns here with a status param, the setup callback
// redirecting rather than showing a bare error page, so it is surfaced as a toast
// and then stripped, which keeps a refresh from repeating the message.
//
// A failed fetch is not an unlinked repository: showing the connect form would
// tell the operator their source is gone and invite them to re-enter it while
// the controlplane is simply unreachable. With nothing linked yet, the whole
// page is the one action that matters.
//
// That distinction is why the read is `sourceGitQuery()` from this feature and
// not `gitSourceQuery()` from features/files: the shared factory catches every
// failure into `null`, which made `null` mean both "no repository" and "we could
// not ask", and left the isError branch below unreachable. The reasoning is in
// features/source/queries.ts; the key is the same, so one cache entry still
// serves the whole console.
export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const queryClient = useQueryClient()

  const { data: gitSource, isPending, isError, isFetching, refetch } = useQuery(sourceGitQuery())

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('connected')) toast.success('github app connected')
    const error = params.get('error')
    if (error) toast.error(error)
    if (params.get('connected') || error) {
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [])

  const syncGit = useMutation({
    mutationKey: SYNC_MUTATION,
    mutationFn: () => api.gitSource.sync(),
    // A sync reconciles everything konfig.hcl declares, so refresh the lot.
    //
    // Rejected: invalidating the seven feature key factories the inventory
    // reads. It is the narrower thing to do and it is wrong here - a sync
    // rewrites profiles, values, modules, files, reactors, orchestrations and
    // schedules, prunes what the repo dropped, and can converge the fleet on
    // top of that, so the list of affected keys is "the console" and a kind
    // added to konfig.hcl later would be missed by a list written today. That
    // failure is silent: the page keeps reporting the inventory from before the
    // sync and looks fine doing it.
    onSuccess: (result) => {
      queryClient.invalidateQueries()
      toast.success(syncOutcomeMessage(result))
    },
    onError: (err) => {
      // The source, even though nothing succeeded. A failed sync is written to
      // the source's `last_error` before the endpoint answers, and that text -
      // which names whether it was auth, the network, or a konfig.hcl that will
      // not parse - is the only useful report there is: the endpoint answers
      // 502 and lib/api replaces every 5xx body with a generic line. This read
      // has no refetchInterval, so without this the page went on showing the
      // state from before the click.
      queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })
      toast.error(syncFailureMessage(err))
    },
  })

  const removeGit = useMutation({
    mutationFn: () => api.gitSource.remove(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })
      toast.success('git source removed')
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not remove git source'),
  })

  // Whether a sync is in flight, read from the mutation cache rather than from
  // this component's own `syncGit.isPending`.
  //
  // A sync clones the repository and reconciles every kind konfig.hcl declares,
  // so it comfortably outlives a navigation - and with the local flag, clicking
  // sync, walking to /agents and coming back showed an idle "sync now" button
  // over a controlplane that was still mid-clone. The second click that invites
  // is a second full sync: mutations do not deduplicate, so both would run.
  // The MutationCache keeps a pending mutation whoever is mounted, which is why
  // the mutation is keyed and the state is asked of the cache instead.
  const syncing =
    useMutationState({ filters: { mutationKey: SYNC_MUTATION, status: 'pending' } }).length > 0

  // The pipeline this page sits at the head of. Every other configuration hub
  // shows the chain around its own object; source shows the one that feeds them
  // all, because "what happens after I push" is the question this page exists to
  // answer and prose alone has never answered it well.
  const sourceStages: FlowStage[] = [
    { label: 'your git repository', hint: 'konfig.hcl', icon: FolderGit2 },
    { label: 'sync', hint: 'push, webhook, or by hand', icon: RefreshCw, subject: true },
    { label: 'profiles, values, modules', icon: Layers, to: '/profiles' },
    { label: 'matching agents', hint: 'converge', icon: Server, to: '/agents' },
  ]

  const header = (
    <>
      <PageHeader
        title="source"
        description={
          <>
            the git repository konfig syncs this organisation's configuration from. profiles,
            values, modules, files, and automation are all declared in{' '}
            <code className="text-ui">konfig.hcl</code> and reconciled on each sync.
          </>
        }
        action={
          gitSource &&
          manager && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  // The guard the disabled attribute cannot make: a click that
                  // lands in the same tick as the state update, or from a
                  // second tab's stale render, would start a second clone.
                  if (!syncing) syncGit.mutate()
                }}
                disabled={syncing}
                aria-busy={syncing}
              >
                <RefreshCw aria-hidden className={syncing ? 'animate-spin' : ''} />
                {syncing ? 'syncing' : 'sync now'}
              </Button>
              <ConfirmDialog
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    // Not while a sync is running: the sync holds the repo's
                    // lock server-side and the operator would be answering a
                    // question about a configuration that is being rewritten
                    // underneath them.
                    disabled={syncing}
                  >
                    disconnect
                  </Button>
                }
                title="disconnect git source"
                description={
                  <>
                    stop syncing from <code>{redactedRepo(gitSource.repo)}</code>? already-synced
                    configuration stays in place, but it will no longer be reconciled.
                  </>
                }
                confirmLabel="disconnect"
                pendingLabel="disconnecting"
                onConfirm={() => removeGit.mutateAsync()}
              />
            </div>
          )
        }
      />
      <FlowPanel stages={sourceStages} docs="config-repo" className="mb-6">
        a sync reads the repository at the configured branch and reconciles what it declares;
        nothing is applied to a host until that host next converges. the objects below are what the
        last sync produced.
      </FlowPanel>
    </>
  )

  if (isPending) {
    return (
      // aria-busy on the container whose content is being swapped (§2), rather
      // than on each grey box: the skeletons are aria-hidden by ui/skeleton
      // itself and the one announcement is the sr-only line below.
      <div aria-busy>
        {header}
        {/* DetailColumns rather than the same grid line typed again: the loaded
            page below is laid out by it, so a skeleton that re-declares the
            columns is one edit away from settling into a different shape than
            the content it stands in for. */}
        <DetailColumns aside={<Skeleton className="h-64" />}>
          <Skeleton className="h-52" />
          {/* One announcement for the surface, not one per skeleton. */}
          <p role="status" className="sr-only">
            loading the git source
          </p>
        </DetailColumns>
      </div>
    )
  }

  if (isError) {
    return (
      <div>
        {header}
        <DetailError>could not load the git source</DetailError>
        {/* A way out of the failure that is not a page reload. DetailError
            names what failed and has no action of its own, and this is the
            page an operator lands on to find out whether the fleet's config
            source is still there - so "try again" belongs next to the answer.
            A refetch rather than an invalidate: nothing was mutated, there is
            no stale cache to throw away. While it runs the query keeps its
            error status, so the page stays on this branch and the button says
            it is working instead of the card flickering through a skeleton. */}
        <div className="mt-4 flex justify-center">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : ''} />
            {isFetching ? 'retrying' : 'retry'}
          </Button>
        </div>
      </div>
    )
  }

  if (!gitSource) {
    return (
      <div>
        {header}
        <ConnectSource manager={manager} />
      </div>
    )
  }

  return (
    <div>
      {header}

      <DetailColumns
        aside={
          <DetailSection label="synced from this repo">
            <Inventory />
          </DetailSection>
        }
      >
        {/* The in-flight sync, as state on the page and not only as a spinner
            in a button that scrolls out of view. A sync clones the repository
            and reconciles every kind konfig.hcl declares, so on a real repo it
            is tens of seconds; the counts beside this and the commit below it
            are from before the click and stay that way until it lands, which is
            the thing worth saying out loud. role="status" because it is an
            answer to something the operator just did. */}
        {syncing && (
          <Alert variant="info" role="status">
            <Loader2 aria-hidden className="animate-spin" />
            <AlertTitle>syncing</AlertTitle>
            <AlertDescription>
              <p>
                cloning <code>{gitSource.branch}</code> and reconciling what konfig.hcl declares.
                the commit and the counts on this page are from the previous sync until this one
                finishes.
              </p>
            </AlertDescription>
          </Alert>
        )}

        <RepositoryCard source={gitSource} manager={manager} />

        {/* Below the repository, because a plan is read against the branch and
            commit named directly above it. */}
        <PlanPanel branch={gitSource.branch} />

        <p className="flex flex-wrap items-center gap-x-3 text-ui text-muted-foreground">
          <span>
            konfig clones the repo on each sync and reconciles what{' '}
            <code className="text-2xs">konfig.hcl</code> declares.
          </span>
          <Link
            to="/documentation"
            hash="github-app"
            className="focus-ring inline-flex items-center gap-1.5 rounded-sm underline underline-offset-4 hover:text-foreground"
          >
            <BookOpen aria-hidden className="size-3.5" /> documentation
          </Link>
        </p>
      </DetailColumns>
    </div>
  )
}
