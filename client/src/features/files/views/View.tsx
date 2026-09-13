import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Copy,
  Download,
  FileBracesCorner,
  FolderGit2,
  Layers,
  Loader2,
  Server,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import type { Artifact } from '@/lib/api/types'
import { api } from '@/lib/api'
import { copyToClipboard } from '@/lib/utils'
import type { CodeLanguage } from '@/lib/highlight'
import {
  fetchFileContent,
  fileContentQuery,
  fileKeys,
  filesQuery,
  gitSourceQuery,
} from '@/features/files/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { artifactUses } from '@/features/profiles/profiles'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { CodeBlock } from '@/components/CodeBlock'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowFill,
} from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

// Above this, an artifact is offered as a download and not rendered: the store
// holds certificates and tarballs as readily as it holds an nginx.conf, and
// highlighting a megabyte of bytes in a dialog helps nobody.
const PREVIEW_LIMIT = 512 * 1024

// Which grammar to highlight an artifact with, from its name. The store is
// addressed by name rather than by path, but the names are paths, so the
// extension is the only signal there is - and `conf` is the right default for a
// store whose whole purpose is configuration files.
function languageFor(name: string): CodeLanguage {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (extension === 'json') return 'json'
  if (extension === 'sh' || extension === 'bash') return 'bash'
  if (extension === 'hcl' || extension === 'tf' || extension === 'tfvars') return 'hcl'
  return 'conf'
}

// An artifact name is a path relative to the repo's files/ directory, so
// `nginx/sites/default.conf` and `nginx/nginx.conf` arrive already grouped by
// the API's ORDER BY name. Splitting the directory off lets the row show that
// grouping instead of rendering every name as one flat identical-weight string.
function splitName(name: string): { directory: string; base: string } {
  const cut = name.lastIndexOf('/')
  if (cut === -1) return { directory: '', base: name }
  return { directory: name.slice(0, cut + 1), base: name.slice(cut + 1) }
}

// Hand the artifact's bytes to the browser as a file.
//
// The content is refetched rather than taken from the preview query, because a
// download is offered for artifacts too large to have been previewed at all.
async function downloadArtifact(file: Artifact) {
  try {
    const content = await fetchFileContent(file.name)
    const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }))
    const anchor = document.createElement('a')
    anchor.href = url
    // The basename: a browser will not write a nested path, and the store's
    // names are paths.
    anchor.download = splitName(file.name).base
    anchor.click()
    URL.revokeObjectURL(url)
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'could not download the artifact')
  }
}

// The artifact's content, on demand.
//
// `GET /files/{name}` has always returned the raw bytes and `konfig` has always
// used it, but the console never wrapped it: the name column was a dead end and
// the only thing a manager could do to an artifact was delete it. An operator
// asking "did the right nginx.conf actually land in the store?" had to leave for
// the CLI, which is the one question this page exists to answer.
function ArtifactPreview({ file }: { file: Artifact }) {
  const [open, setOpen] = useState(false)
  const previewable = file.size <= PREVIEW_LIMIT

  const {
    data: content,
    isPending,
    isError,
    error,
  } = useQuery({ ...fileContentQuery(file.name), enabled: open && previewable })

  const { directory, base } = splitName(file.name)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {/* The name itself is the affordance: a second "view" column would put
            the action somewhere other than the thing it acts on. */}
        <Button variant="link" className="h-auto max-w-full justify-start p-0 font-normal">
          <span className="truncate">
            {directory && <span className="text-muted-foreground">{directory}</span>}
            <span className="font-medium">{base}</span>
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="break-all font-mono text-sm">{file.name}</DialogTitle>
          <DialogDescription data-verbatim>
            {formatBytes(file.size)} · konfig://{file.name}
          </DialogDescription>
        </DialogHeader>

        {!previewable ? (
          // Not an error: the store is allowed to hold big things, and saying so
          // is more use than an empty pane or a frozen tab.
          <p className="py-4 text-sm text-muted-foreground">
            this artifact is too large to preview. download it to read it.
          </p>
        ) : isPending ? (
          <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            loading the artifact…
          </div>
        ) : isError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>could not read this artifact</AlertTitle>
            <AlertDescription>
              <p className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed">
                {error instanceof Error ? error.message : 'the request failed'}
              </p>
            </AlertDescription>
          </Alert>
        ) : (
          // CodeBlock rather than a bare <pre>: it already carries the language
          // label, the copy action, and a horizontally scrollable region with a
          // tab stop, which is what a config file needs to be readable.
          <CodeBlock
            code={content}
            language={languageFor(file.name)}
            className="max-h-[60dvh] overflow-y-auto"
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void downloadArtifact(file)}>
            <Download aria-hidden />
            download
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void copyToClipboard(`konfig://${file.name}`, 'reference copied')}
          >
            <Copy aria-hidden />
            copy reference
          </Button>
          {/* The digest, as something to paste next to what an agent reports
              rather than something to read off the row and compare by eye. */}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void copyToClipboard(file.hash, 'hash copied')}
          >
            <Copy aria-hidden />
            copy hash
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// A git source owns files/ once it is set: the sync prunes any artifact the
// repo does not carry, so the controlplane refuses a delete here (409) rather
// than accepting one the next sync silently undoes. Offering the button and
// reporting the refusal would be a worse way to say the same thing, so the
// column goes, exactly as the profile pages dropped theirs.
//
// Which config actually pulls each artifact: a `file` resource references one
// as konfig://<name>, so the documents name their own dependencies.
export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')

  const { data: files, isLoading, isError } = useQuery(filesQuery())
  // isSuccess, not just the data: gitSourceQuery now rethrows anything that is
  // not a 404, so `undefined` here means "we could not ask" as well as "still
  // asking". Reading it as `!gitSource` would put the delete column back during
  // a controlplane outage - offering a manager a button whose request cannot
  // even reach the server, for a store that may well be git-owned.
  const { data: gitSource, isSuccess: gitSourceKnown } = useQuery(gitSourceQuery())
  const gitManaged = !!gitSource?.repo
  const { data: profiles, isSuccess: profilesKnown } = useQuery(profilesQuery())
  const { data: modules, isSuccess: modulesKnown } = useQuery(modulesQuery())
  const usesKnown = profilesKnown && modulesKnown

  const remove = useMutation({
    mutationFn: (n: string) => api.files.remove(n),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: fileKeys.all })
      toast.success('artifact deleted')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete'),
  })

  const canDelete = manager && gitSourceKnown && !gitManaged
  const columns = canDelete ? 6 : 5
  const query = search.trim().toLowerCase()
  const all = files ?? []
  const shown = all.filter((f) => query === '' || f.name.toLowerCase().includes(query))
  const total = all.reduce((sum, f) => sum + f.size, 0)

  // Where an artifact comes from depends on whether a repo is linked, so the
  // first stage says which of the two this organisation is actually doing rather
  // than listing both and leaving the operator to work it out.
  const fileStages: FlowStage[] = [
    gitManaged
      ? {
          label: "the repo's files/ directory",
          hint: 'added by commit',
          icon: FolderGit2,
          to: '/source',
        }
      : { label: 'an upload', hint: 'cli or console', icon: FolderGit2, to: '/source' },
    { label: 'the artifact', hint: 'konfig://<name>', icon: FileBracesCorner, subject: true },
    { label: 'a file resource', hint: 'source = konfig://<name>', icon: Layers, to: '/profiles' },
    { label: 'matching agents', hint: 'fetch and write it', icon: Server, to: '/agents' },
  ]

  return (
    <div>
      <PageHeader
        title="files"
        count={all.length}
        description={
          <>
            artifacts a <code className="text-ui">file</code> resource references with{' '}
            <code className="text-ui">source = "konfig://&lt;name&gt;"</code>.{' '}
            {gitManaged ? (
              <>
                managed as code in your git source: the sync adds what the repo's{' '}
                <code className="text-ui">files/</code> directory carries and prunes what it does
                not, so an artifact is added and removed by commit.
              </>
            ) : (
              <>
                filled by a git source sync from the repo's <code className="text-ui">files/</code>{' '}
                directory.
              </>
            )}
          </>
        }
      />

      {/* The artifact store is the one configuration object that is not itself
          config: it holds bytes a resource points at. The chain is what says so,
          because a table of names and sizes gives an operator no way to tell how
          an artifact reaches a host - or that it never does unless some file
          resource names it. */}
      <FlowPanel stages={fileStages} docs="file-store" className="mb-6">
        an artifact is inert until a <code className="text-ui">file</code> resource names it: the
        store is addressed by name, not by path, so the same artifact can back a file on every host
        in the fleet. the agent fetches it on converge and writes it with the mode and ownership the
        resource asks for.
      </FlowPanel>

      {all.length > 0 && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search artifacts (try a directory: nginx/)"
        >
          {/* data-verbatim: the console lowercases its chrome, which turned the
              byte units into "1.5 kb". A unit is not chrome. */}
          <span
            data-verbatim
            className="shrink-0 whitespace-nowrap text-ui tabular-nums text-muted-foreground sm:ml-2"
          >
            {formatBytes(total)} stored
          </span>
        </ListSearch>
      )}

      <ListCard>
        <Table>
          {/* sr-only, because the columns alone do not say what this table is a
              table of, and nothing else on the page names it for a reader who
              lands inside it. */}
          <TableCaption className="sr-only">artifacts in the file store</TableCaption>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>hash</TableHead>
              <TableHead className="text-right">size</TableHead>
              <TableHead className="text-right">used by</TableHead>
              <TableHead>added</TableHead>
              {/* The column holds an action, not data. It used to be aria-hidden,
                  which took the header out of the accessibility tree while every
                  body row still emitted a cell underneath it: the column existed
                  for a screen reader with nothing naming it. sr-only keeps it
                  named and keeps the header row visually unchanged. */}
              {canDelete && (
                <TableHead className="w-10">
                  <span className="sr-only">actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={columns} />}

            {/* A failed fetch is not an empty store: saying "no artifacts yet"
                here would send an operator to re-sync a git source that is fine. */}
            {isError && <ListError colSpan={columns} subject="artifacts" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={columns}
                icon={FileBracesCorner}
                title="no artifacts yet"
                hint="sync a git source to fill the store."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={columns} label="artifacts" />
            )}

            {shown.map((file) => {
              const uses = usesKnown ? artifactUses(file.name, profiles ?? [], modules ?? []) : []
              return (
                <TableRow key={file.id}>
                  {/* The name opens the artifact. Everything else in the row is
                      metadata about bytes nobody could read from here. */}
                  <TableCell className="max-w-xs font-medium">
                    <ArtifactPreview file={file} />
                  </TableCell>
                  {/* A sha256 is 64 characters: it truncates to keep the row one
                      line, with the whole digest still readable on hover for
                      comparing against what the agent reports. HintTooltip rather
                      than a native `title`: that was pointer-only, unreachable
                      from the keyboard, and did not survive the tooltip
                      preference - while the "used by" cell two columns over had
                      already been moved off it for exactly those reasons. The
                      digest is copyable from the artifact's dialog, which is
                      where copying it is one click rather than a selection. */}
                  <RowFill>
                    <HintTooltip
                      hint={file.hash}
                      className="font-mono text-ui text-muted-foreground"
                      underline={false}
                    >
                      {file.hash}
                    </HintTooltip>
                  </RowFill>
                  <TableCell
                    data-verbatim
                    className="text-right tabular-nums text-muted-foreground"
                  >
                    {formatBytes(file.size)}
                  </TableCell>
                  {/* An artifact nothing references is a leftover; one referenced
                    by config that no longer exists would fail a sync. */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {/* HintTooltip rather than a focusable span: the count's whole
                        meaning lived in the tooltip, and a reader who has tooltips
                        switched off (ui/tooltip.tsx honours that) was left tabbing
                        onto something announced as a bare "0". The hint is sr-only
                        text as well, so it survives the preference. */}
                    {!usesKnown ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : uses.length === 0 ? (
                      <HintTooltip
                        hint={`no profile or module references konfig://${file.name}`}
                        className="text-foreground/70"
                      >
                        0
                      </HintTooltip>
                    ) : (
                      <HintTooltip
                        hint={`referenced by ${uses.map((use) => `${use.kind} ${use.name}`).join(', ')}`}
                      >
                        {uses.length}
                      </HintTooltip>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <DateTooltip date={file.created_at} />
                  </TableCell>
                  {canDelete && (
                    <TableCell className="text-right">
                      {/* A git sync prunes the store to what the repo holds, so
                          deleting here is a real loss until the next sync restores
                          it: the destructive variant says so up front rather than
                          only on hover. */}
                      <ConfirmDialog
                        trigger={
                          <Button
                            size="icon-sm"
                            variant="destructive"
                            aria-label={`delete ${file.name}`}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        }
                        title="delete artifact"
                        description={
                          <>
                            permanently delete <code>{file.name}</code> from the file store? config
                            that references it via <code>konfig://{file.name}</code> will fail to
                            sync until it is restored.
                          </>
                        }
                        confirmLabel="delete"
                        onConfirm={() => remove.mutateAsync(file.name)}
                      />
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
