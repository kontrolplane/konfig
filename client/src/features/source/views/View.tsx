import { useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  BookOpen,
  Braces,
  CalendarClock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileBracesCorner,
  FolderGit2,
  Layers,
  Lock,
  Package,
  RefreshCw,
  Server,
  Workflow,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api, BASE_URL } from '@/lib/api'
import { copyToClipboard } from '@/lib/utils'
import { fileKeys, filesQuery, gitSourceQuery } from '@/features/files/queries'
import { agentsQuery } from '@/features/agents/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { valuesQuery } from '@/features/values/queries'
import { modulesQuery } from '@/features/modules/queries'
import { reactorsQuery } from '@/features/reactors/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { HintTooltip } from '@/components/HintTooltip'
import { EmptyState, InventoryRow } from '@/components/List'
import {
  DetailCard,
  DetailColumns,
  DetailError,
  DetailRow,
  DetailSection,
} from '@/components/Detail'
import { PLAN_ANCHOR, PlanPanel } from '@/features/source/components/PlanPanel'
import { sourceRoute } from '@/features/source/routes'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'

// looksLikeAuthError spots the git clone failures that mean "you need
// credentials" (a private repo without an app, or a revoked one), so the UI can
// point the operator at the GitHub App setup instead of a raw git message.
function looksLikeAuthError(error: string): boolean {
  return /authentication|could not read username|terminal prompts disabled|403|permission denied|repository not found/i.test(
    error,
  )
}

// The url a forge posts to so a push triggers a sync. The secret in the path is
// the capability: GET /git-source returns it precisely so the console can show
// an operator what to paste into GitHub's webhook settings.
function webhookUrl(secret: string): string {
  return `${BASE_URL}/git-source/webhook/${secret}`
}

// A browsable url for the repo, when it is one we can link to. A local path or
// an ssh remote gets no link rather than a broken one.
function browseUrl(repo: string): string | null {
  if (!/^https?:\/\//.test(repo)) return null
  return repo.replace(/\.git$/, '')
}

// Everything konfig.hcl declares, so the source page answers "what did this
// repo actually produce?" and links straight to each list.
// Each count carries its own pending flag: without it a controlplane that is
// down renders the same em dash as one that is still answering, so the inventory
// read as "this repo declares nothing" whenever it could not be asked.
function Inventory() {
  const { data: profiles, isPending: profilesPending } = useQuery(profilesQuery())
  const { data: values, isPending: valuesPending } = useQuery(valuesQuery())
  const { data: modules, isPending: modulesPending } = useQuery(modulesQuery())
  const { data: files, isPending: filesPending } = useQuery(filesQuery())
  const { data: reactors, isPending: reactorsPending } = useQuery(reactorsQuery())
  const { data: orchestrations, isPending: orchestrationsPending } = useQuery(orchestrationsQuery())
  const { data: schedules, isPending: schedulesPending } = useQuery(schedulesQuery())

  return (
    <Card className="gap-0 p-0">
      {/* A real list, so a screen reader announces how many kinds of thing the
          repo produced before the operator walks them. */}
      <ul className="divide-y divide-border">
        <li>
          <InventoryRow
            to="/profiles"
            label="profiles"
            count={profiles?.length}
            loading={profilesPending}
            icon={Layers}
          />
        </li>
        <li>
          <InventoryRow
            to="/values"
            label="values"
            count={values?.length}
            loading={valuesPending}
            icon={Braces}
          />
        </li>
        <li>
          <InventoryRow
            to="/modules"
            label="modules"
            count={modules?.length}
            loading={modulesPending}
            icon={Package}
          />
        </li>
        <li>
          <InventoryRow
            to="/files"
            label="files"
            count={files?.length}
            loading={filesPending}
            icon={FileBracesCorner}
          />
        </li>
        <li>
          <InventoryRow
            to="/automation"
            label="reactors"
            count={reactors?.length}
            loading={reactorsPending}
            icon={Zap}
          />
        </li>
        <li>
          <InventoryRow
            to="/automation/orchestrations"
            label="orchestrations"
            count={orchestrations?.length}
            loading={orchestrationsPending}
            icon={Workflow}
          />
        </li>
        <li>
          <InventoryRow
            to="/automation/schedules"
            label="schedules"
            count={schedules?.length}
            loading={schedulesPending}
            icon={CalendarClock}
          />
        </li>
      </ul>
    </Card>
  )
}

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
export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const queryClient = useQueryClient()

  const { data: gitSource, isPending, isError, isFetching, refetch } = useQuery(gitSourceQuery())
  // How far a sync reaches, for the confirmation below. A count we could not
  // fetch is reported as "every online agent" rather than as a wrong number.
  const { data: agents } = useQuery(agentsQuery())
  const online = agents?.filter((agent) => agent.status === 'online').length

  const [repo, setRepo] = useState('')
  const [branch, setBranch] = useState('')
  const [syncOpen, setSyncOpen] = useState(false)
  const [webhookShown, setWebhookShown] = useState(false)

  const invalidateGit = () => queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })

  // The GitHub App round-trip, read off the route rather than off
  // window.location: the params are typed, and clearing them is a navigation the
  // router knows about instead of a history.replaceState that left the router's
  // own search state disagreeing with the address bar.
  const search = sourceRoute.useSearch()
  const navigate = useNavigate({ from: sourceRoute.fullPath })

  useEffect(() => {
    if (!search.connected && !search.error) return
    if (search.connected) toast.success('github app connected')
    if (search.error) toast.error(search.error)
    // Replace, so a refresh does not repeat the message and Back does not step
    // through it.
    void navigate({ search: {}, replace: true })
  }, [search.connected, search.error, navigate])

  const setGit = useMutation({
    mutationFn: () => api.gitSource.set(repo.trim(), branch.trim() || 'main'),
    onSuccess: () => {
      invalidateGit()
      setRepo('')
      setBranch('')
      toast.success('git source saved')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save git source'),
  })

  const syncGit = useMutation({
    mutationFn: () => api.gitSource.sync(),
    // A sync reconciles everything konfig.hcl declares, so refresh the lot.
    onSuccess: (result) => {
      queryClient.invalidateQueries()
      toast.success(`synced ${result.sha.slice(0, 7)}`)
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'sync failed'),
    // onSettled, not just onSuccess: a failed sync used to leave every fact on
    // this page describing the *previous* attempt - "last sync failed" with the
    // old error, "last synced" with the old timestamp, the old commit - while
    // the only record of what had just happened was a toast that disappeared.
    // It matters here more than elsewhere because the request is synchronous
    // server-side and unbounded: a proxy timeout surfaces as "sync failed" for a
    // sync that actually succeeded, and only a refetch of last_error /
    // last_synced_at / last_sha can correct the impression.
    onSettled: () => {
      void invalidateGit()
    },
  })

  const removeGit = useMutation({
    mutationFn: () => api.gitSource.remove(),
    onSuccess: () => {
      invalidateGit()
      toast.success('git source removed')
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not remove git source'),
  })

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
              {/* Confirmed, and controlled so the "plan it first" link can close
                  it. This was the one button on the page that reaches every host
                  in the fleet - a sync reconciles everything konfig.hcl declares,
                  prunes what it does not, and then (converge-on-sync is the
                  controlplane's default) dispatches a converge to every online
                  agent - and it fired on a single click, while `disconnect`,
                  which changes nothing on any host, was the action behind a
                  dialog. The risk gradient was exactly inverted. */}
              <ConfirmDialog
                open={syncOpen}
                onOpenChange={setSyncOpen}
                trigger={
                  <Button size="sm" disabled={syncGit.isPending} aria-busy={syncGit.isPending}>
                    <RefreshCw aria-hidden className={syncGit.isPending ? 'animate-spin' : ''} />
                    {syncGit.isPending ? 'syncing' : 'sync now'}
                  </Button>
                }
                title={`sync from ${gitSource.branch}`}
                description={
                  <>
                    reconcile this organisation from <code>{gitSource.repo}</code> at{' '}
                    <code>{gitSource.branch}</code>. the sync adds and updates everything{' '}
                    <code>konfig.hcl</code> declares and prunes what it no longer does, then - with
                    converge-on-sync enabled, which is the default - converges{' '}
                    {online === undefined
                      ? 'every online agent'
                      : `${online} online agent${online === 1 ? '' : 's'}`}{' '}
                    as soon as anything changed.
                    <br />
                    {/* The plan panel is the pre-flight this dialog is asking the
                        operator to have done, and it is further down this same
                        page: a button rather than an anchor, so the dialog closes
                        before the scroll instead of moving the page underneath a
                        modal. */}
                    <button
                      type="button"
                      className="prose-link mt-2 inline-flex"
                      onClick={() => {
                        setSyncOpen(false)
                        document
                          .getElementById(PLAN_ANCHOR)
                          ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                      }}
                    >
                      plan this ref first
                    </button>
                  </>
                }
                confirmLabel="sync now"
                onConfirm={() => syncGit.mutateAsync()}
              />
              <ConfirmDialog
                trigger={
                  // Destructive rather than the muted override this carried: a
                  // ghost button dialled down further than ghost already is, for
                  // the action that stops the organisation's configuration being
                  // reconciled at all. The trigger now matches the confirm it
                  // opens.
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                  >
                    disconnect
                  </Button>
                }
                title="disconnect git source"
                description={
                  <>
                    stop syncing from <code>{gitSource.repo}</code>? already-synced configuration
                    stays in place, but it will no longer be reconciled.
                  </>
                }
                confirmLabel="disconnect"
                onConfirm={() => removeGit.mutateAsync()}
              />
            </div>
          )
        }
      />
      {/* "nothing is applied to a host until that host next converges" read as
          "not now", which is the opposite of what the default configuration
          does: converge-on-sync dispatches to every online agent the moment a
          sync changes anything. */}
      <FlowPanel stages={sourceStages} docs="config-repo" className="mb-6">
        a sync reads the repository at the configured branch and reconciles what it declares, and
        matching agents converge once the sync completes. the objects below are what the last sync
        produced.
      </FlowPanel>

      {/* A sync clones the repo, renders every profile, and dispatches: on a
          large repo that is tens of seconds of a spinning button and no other
          sign of life, which reads as a click that did nothing. */}
      {syncGit.isPending && (
        <p role="status" className="mb-6 flex items-center gap-2 text-ui text-muted-foreground">
          <RefreshCw aria-hidden className="size-3.5 animate-spin" />
          cloning {gitSource?.repo} and reconciling what it declares. this can take a while on a
          large repository; leaving the page does not cancel it.
        </p>
      )}
    </>
  )

  if (isPending) {
    return (
      <div>
        {header}
        {/* DetailColumns rather than the same grid line typed again: the loaded
            page below is laid out by it, so a skeleton that re-declares the
            columns is one edit away from settling into a different shape than
            the content it stands in for. */}
        <DetailColumns aside={<Skeleton className="h-64" />}>
          <Skeleton className="h-52" />
        </DetailColumns>
      </div>
    )
  }

  if (isError) {
    return (
      <div>
        {header}
        {/* Reachable again. gitSourceQuery used to map every failure - a 500, a
            dropped connection - onto the same `null` a real 404 produced, so
            this branch was dead code and an outage fell through to the
            "no git source connected" form below: the page told an operator their
            source was gone and invited them to type it in again while the
            controlplane was simply unreachable. */}
        <DetailError>could not load the git source</DetailError>
        <div className="mt-4 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : ''} />
            {isFetching ? 'retrying' : 'try again'}
          </Button>
        </div>
      </div>
    )
  }

  if (!gitSource) {
    return (
      <div>
        {header}
        <Card className="p-6">
          <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-8 text-center">
            {/* The shared block rather than a second copy of it: this one had
                drifted to its own sizing, so the same "nothing here yet" state
                was two shapes depending on the page. */}
            <EmptyState
              icon={FolderGit2}
              title="no git source connected"
              hint={
                <>
                  point konfig at a repository with a <code className="text-ui">konfig.hcl</code> at
                  its root. every sync reconciles what it declares.
                </>
              }
            />

            {manager ? (
              <form
                className="w-full space-y-3 pt-2 text-left"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (repo.trim()) setGit.mutate()
                }}
              >
                <div className="flex flex-col gap-3 sm:flex-row">
                  <div className="flex-1 space-y-1.5">
                    <Label htmlFor="repo">repository</Label>
                    <Input
                      id="repo"
                      placeholder="https://github.com/org/config.git"
                      value={repo}
                      onChange={(e) => setRepo(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5 sm:w-32">
                    <Label htmlFor="branch">branch</Label>
                    <Input
                      id="branch"
                      placeholder="main"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {/* Pending feedback like the sync button's: a clone of a large
                      repo takes long enough that a button which only greys out
                      reads as a click that did nothing. */}
                  <Button
                    type="submit"
                    disabled={!repo.trim() || setGit.isPending}
                    aria-busy={setGit.isPending}
                  >
                    {setGit.isPending ? 'connecting' : 'connect repository'}
                  </Button>
                  <Link
                    to="/documentation"
                    hash="github-app"
                    className="inline-flex items-center gap-1.5 text-ui text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    <Lock aria-hidden className="size-3.5" /> syncing a private repo
                  </Link>
                </div>
              </form>
            ) : (
              <p className="text-sm text-muted-foreground">ask an owner or admin to connect one.</p>
            )}
          </div>
        </Card>
      </div>
    )
  }

  const url = browseUrl(gitSource.repo)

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
        {gitSource.last_error && (
          // The shared Alert rather than a hand-typed destructive box. This one
          // and the plan panel's below it were the same block with a different
          // radius and padding, so a single screen showed two shapes of failure.
          // No role: this describes state that is already here, it is not a
          // response to anything the operator just did.
          <Alert variant="destructive">
            <AlertTriangle aria-hidden />
            <AlertTitle>last sync failed</AlertTitle>
            <AlertDescription>
              {/* Git writes its failures over several lines ("remote: …" then
                  "fatal: …"): keep them as written and wrap rather than overflow,
                  because this text is what the operator pastes into a ticket. */}
              <p className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed">
                {gitSource.last_error}
              </p>
              {looksLikeAuthError(gitSource.last_error) &&
                gitSource.github_installation_id === 0 && (
                  <p className="text-ui text-muted-foreground">
                    this looks like a private repository.{' '}
                    {manager && (
                      <>
                        <a href={api.gitSource.githubInstallUrl} className="underline">
                          connect a github app
                        </a>
                        , or read the{' '}
                      </>
                    )}
                    <Link to="/documentation" hash="github-app" className="underline">
                      setup walkthrough
                    </Link>
                    .
                  </p>
                )}
            </AlertDescription>
          </Alert>
        )}

        <DetailSection label="repository">
          <DetailCard>
            <DetailRow label="repository">
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 hover:underline"
                >
                  <code className="break-all text-ui">{gitSource.repo}</code>
                  <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  {/* The icon is the only hint that this leaves the console. */}
                  <span className="sr-only">opens in a new tab</span>
                </a>
              ) : (
                <code className="break-all text-ui">{gitSource.repo}</code>
              )}
            </DetailRow>
            <DetailRow label="branch">
              <code className="text-ui font-normal">{gitSource.branch}</code>
            </DetailRow>
            <DetailRow label="last synced">
              {gitSource.last_synced_at ? (
                <span className="font-normal">
                  <DateTooltip date={gitSource.last_synced_at} />
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">never</span>
              )}
            </DetailRow>
            <DetailRow label="commit">
              {gitSource.last_sha ? (
                // Abbreviated to stay on one line, with the full 40 characters
                // on hover: an operator comparing against the repo needs it.
                // HintTooltip rather than a native `title`, which is pointer-only
                // and ignores the tooltip preference; and since a sha is compared
                // rather than read, clicking copies it.
                <span className="inline-flex items-center gap-1.5">
                  <HintTooltip
                    hint={gitSource.last_sha}
                    className="font-mono text-ui font-normal"
                    underline={false}
                  >
                    {gitSource.last_sha.slice(0, 7)}
                  </HintTooltip>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="copy the full commit sha"
                    onClick={() => void copyToClipboard(gitSource.last_sha, 'commit copied')}
                  >
                    <Copy aria-hidden />
                  </Button>
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">—</span>
              )}
            </DetailRow>
            {/* The flow panel's sync stage says "push, webhook, or by hand" and
                the webhook was the one of the three the console never showed, so
                the only advertised path to push-triggered sync was reachable
                only from the CLI. The url is a capability - anyone holding it can
                trigger a sync - so it is manager-only and revealed on request
                rather than printed into the page for a screenshot to leak. */}
            {manager && gitSource.webhook_secret && (
              <DetailRow label="webhook">
                <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                  {webhookShown ? (
                    <code className="break-all text-ui font-normal">
                      {webhookUrl(gitSource.webhook_secret)}
                    </code>
                  ) : (
                    <code aria-hidden className="text-ui font-normal text-muted-foreground">
                      ••••••••••••
                    </code>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={webhookShown ? 'hide the webhook url' : 'reveal the webhook url'}
                    onClick={() => setWebhookShown((shown) => !shown)}
                  >
                    {webhookShown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="copy the webhook url"
                    onClick={() =>
                      void copyToClipboard(
                        webhookUrl(gitSource.webhook_secret ?? ''),
                        'webhook url copied',
                      )
                    }
                  >
                    <Copy aria-hidden />
                  </Button>
                </span>
              </DetailRow>
            )}
            <DetailRow label="access">
              {gitSource.github_installation_id > 0 ? (
                <span className="inline-flex items-center gap-1.5 font-normal">
                  <Lock aria-hidden className="size-3.5 text-muted-foreground" />
                  github app #{gitSource.github_installation_id}
                  {manager && (
                    <a
                      href={api.gitSource.githubInstallUrl}
                      className="text-ui text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      reconfigure
                    </a>
                  )}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-normal text-muted-foreground">
                  anonymous clone
                  {manager && (
                    <a
                      href={api.gitSource.githubInstallUrl}
                      className="text-ui underline underline-offset-4 hover:text-foreground"
                    >
                      connect a github app
                    </a>
                  )}
                </span>
              )}
            </DetailRow>
          </DetailCard>
        </DetailSection>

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
            className="inline-flex items-center gap-1.5 underline underline-offset-4 hover:text-foreground"
          >
            <BookOpen aria-hidden className="size-3.5" /> documentation
          </Link>
        </p>
      </DetailColumns>
    </div>
  )
}
