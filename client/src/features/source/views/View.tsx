import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  BookOpen,
  Braces,
  CalendarClock,
  ExternalLink,
  FileBracesCorner,
  FolderGit2,
  Layers,
  Lock,
  Package,
  RefreshCw,
  Workflow,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api } from '@/lib/api'
import { fileKeys, filesQuery, gitSourceQuery } from '@/features/files/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { valuesQuery } from '@/features/values/queries'
import { modulesQuery } from '@/features/modules/queries'
import { reactorsQuery } from '@/features/reactors/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { InventoryRow } from '@/components/List'
import { DetailCard, DetailColumns, DetailRow, DetailSection } from '@/components/Detail'
import { PlanPanel } from '@/features/source/components/PlanPanel'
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

// A browsable url for the repo, when it is one we can link to. A local path or
// an ssh remote gets no link rather than a broken one.
function browseUrl(repo: string): string | null {
  if (!/^https?:\/\//.test(repo)) return null
  return repo.replace(/\.git$/, '')
}

// Everything konfig.hcl declares, so the source page answers "what did this
// repo actually produce?" and links straight to each list.
function Inventory() {
  const { data: profiles } = useQuery(profilesQuery())
  const { data: values } = useQuery(valuesQuery())
  const { data: modules } = useQuery(modulesQuery())
  const { data: files } = useQuery(filesQuery())
  const { data: reactors } = useQuery(reactorsQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: schedules } = useQuery(schedulesQuery())

  return (
    <Card className="gap-0 p-0">
      {/* A real list, so a screen reader announces how many kinds of thing the
          repo produced before the operator walks them. */}
      <ul className="divide-y divide-border">
        <li>
          <InventoryRow to="/profiles" label="profiles" count={profiles?.length} icon={Layers} />
        </li>
        <li>
          <InventoryRow to="/values" label="values" count={values?.length} icon={Braces} />
        </li>
        <li>
          <InventoryRow to="/modules" label="modules" count={modules?.length} icon={Package} />
        </li>
        <li>
          <InventoryRow to="/files" label="files" count={files?.length} icon={FileBracesCorner} />
        </li>
        <li>
          <InventoryRow to="/automation" label="reactors" count={reactors?.length} icon={Zap} />
        </li>
        <li>
          <InventoryRow
            to="/automation/orchestrations"
            label="orchestrations"
            count={orchestrations?.length}
            icon={Workflow}
          />
        </li>
        <li>
          <InventoryRow
            to="/automation/schedules"
            label="schedules"
            count={schedules?.length}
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

  const { data: gitSource, isPending, isError } = useQuery(gitSourceQuery())

  const [repo, setRepo] = useState('')
  const [branch, setBranch] = useState('')

  const invalidateGit = () => queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('connected')) toast.success('github app connected')
    const error = params.get('error')
    if (error) toast.error(error)
    if (params.get('connected') || error) {
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [])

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

  const header = (
    <PageHeader
      title="source"
      description={
        <>
          the git repository konfig syncs this organisation's configuration from. profiles, values,
          modules, files, and automation are all declared in{' '}
          <code className="text-xs">konfig.hcl</code> and reconciled on each sync.
        </>
      }
      action={
        gitSource &&
        manager && (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => syncGit.mutate()}
              disabled={syncGit.isPending}
              aria-busy={syncGit.isPending}
            >
              <RefreshCw aria-hidden className={syncGit.isPending ? 'animate-spin' : ''} />
              {syncGit.isPending ? 'syncing' : 'sync now'}
            </Button>
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="ghost" className="text-muted-foreground">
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
  )

  if (isPending) {
    return (
      <div>
        {header}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Skeleton className="h-52" />
          <Skeleton className="h-64" />
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <div>
        {header}
        <Card className="flex flex-col items-center gap-2 py-16 text-center">
          <p className="font-medium">could not load the git source</p>
          <p className="text-sm text-muted-foreground">
            the request to the controlplane failed; reload to try again.
          </p>
        </Card>
      </div>
    )
  }

  if (!gitSource) {
    return (
      <div>
        {header}
        <Card className="p-6">
          <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <FolderGit2 aria-hidden className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="font-medium">no git source connected</p>
              <p className="text-sm text-muted-foreground">
                point konfig at a repository with a <code className="text-xs">konfig.hcl</code> at
                its root. every sync reconciles what it declares.
              </p>
            </div>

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
                  <Button type="submit" disabled={!repo.trim() || setGit.isPending}>
                    connect repository
                  </Button>
                  <Link
                    to="/documentation"
                    hash="github-app"
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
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
          <div className="space-y-1.5 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
            <p className="flex items-center gap-2 text-sm font-medium text-destructive">
              <AlertTriangle aria-hidden className="size-4 shrink-0" /> last sync failed
            </p>
            {/* Git writes its failures over several lines ("remote: …" then
                "fatal: …"): keep them as written and wrap rather than overflow,
                because this text is what the operator pastes into a ticket. */}
            <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-destructive/90">
              {gitSource.last_error}
            </p>
            {looksLikeAuthError(gitSource.last_error) && gitSource.github_installation_id === 0 && (
              <p className="text-xs text-muted-foreground">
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
          </div>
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
                  <code className="break-all text-xs">{gitSource.repo}</code>
                  <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  {/* The icon is the only hint that this leaves the console. */}
                  <span className="sr-only">opens in a new tab</span>
                </a>
              ) : (
                <code className="break-all text-xs">{gitSource.repo}</code>
              )}
            </DetailRow>
            <DetailRow label="branch">
              <code className="text-xs font-normal">{gitSource.branch}</code>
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
                <code className="text-xs font-normal" title={gitSource.last_sha}>
                  {gitSource.last_sha.slice(0, 7)}
                </code>
              ) : (
                <span className="font-normal text-muted-foreground">—</span>
              )}
            </DetailRow>
            <DetailRow label="access">
              {gitSource.github_installation_id > 0 ? (
                <span className="inline-flex items-center gap-1.5 font-normal">
                  <Lock aria-hidden className="size-3.5 text-muted-foreground" />
                  github app #{gitSource.github_installation_id}
                  {manager && (
                    <a
                      href={api.gitSource.githubInstallUrl}
                      className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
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
                      className="text-xs underline underline-offset-4 hover:text-foreground"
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

        <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          <span>
            konfig clones the repo on each sync and reconciles what{' '}
            <code className="text-[11px]">konfig.hcl</code> declares.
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
