import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileBracesCorner, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api } from '@/lib/api'
import { fileKeys, filesQuery, gitSourceQuery } from '@/features/files/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { artifactUses } from '@/features/profiles/profiles'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowFill,
} from '@/components/List'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Table,
  TableBody,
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

export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')

  const { data: files, isLoading, isError } = useQuery(filesQuery())
  // A git source owns files/ once it is set: the sync prunes any artifact the
  // repo does not carry, so the controlplane refuses a delete here (409) rather
  // than accepting one the next sync silently undoes. Offering the button and
  // reporting the refusal would be a worse way to say the same thing, so the
  // column goes, exactly as the profile pages dropped theirs.
  const { data: gitSource } = useQuery(gitSourceQuery())
  const gitManaged = !!gitSource?.repo
  // Which config actually pulls each artifact: a `file` resource references one
  // as konfig://<name>, so the documents name their own dependencies.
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

  const canDelete = manager && !gitManaged
  const columns = canDelete ? 6 : 5
  const query = search.trim().toLowerCase()
  const all = files ?? []
  const shown = all.filter((f) => query === '' || f.name.toLowerCase().includes(query))
  const total = all.reduce((sum, f) => sum + f.size, 0)

  return (
    <div>
      <PageHeader
        title="files"
        count={all.length}
        description={
          <>
            artifacts a <code className="text-xs">file</code> resource references with{' '}
            <code className="text-xs">source = "konfig://&lt;name&gt;"</code>.{' '}
            {gitManaged ? (
              <>
                managed as code in your git source: the sync adds what the repo's{' '}
                <code className="text-xs">files/</code> directory carries and prunes what it does
                not, so an artifact is added and removed by commit.
              </>
            ) : (
              <>
                filled by a git source sync from the repo's <code className="text-xs">files/</code>{' '}
                directory.
              </>
            )}
          </>
        }
      />

      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search artifacts">
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:ml-2">
            {formatBytes(total)} stored
          </span>
        </ListSearch>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>hash</TableHead>
              <TableHead className="text-right">size</TableHead>
              <TableHead className="text-right">used by</TableHead>
              <TableHead>added</TableHead>
              {/* The delete column holds an action, not data, so it stays out of
                  the row's spoken columns rather than announcing a blank header. */}
              {canDelete && <TableHead aria-hidden className="w-10" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={columns} />}

            {/* A failed fetch is not an empty store: saying "no artifacts yet"
                here would send an operator to re-sync a git source that is fine. */}
            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={columns}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  artifacts could not be loaded; the request to the controlplane failed.
                </TableCell>
              </TableRow>
            )}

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
                  <TableCell className="font-medium">{file.name}</TableCell>
                  {/* A sha256 is 64 characters: it truncates to keep the row one
                      line, with the whole digest still readable on hover for
                      comparing against what the agent reports. */}
                  <RowFill>
                    <code className="text-xs text-muted-foreground" title={file.hash}>
                      {file.hash}
                    </code>
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatBytes(file.size)}
                  </TableCell>
                  {/* An artifact nothing references is a leftover; one referenced
                    by config that no longer exists would fail a sync. */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {!usesKnown ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : uses.length === 0 ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            tabIndex={0}
                            className="text-foreground/70 underline decoration-dotted"
                          >
                            0
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          no profile or module references konfig://{file.name}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span tabIndex={0} className="underline decoration-dotted">
                            {uses.length}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          referenced by {uses.map((use) => `${use.kind} ${use.name}`).join(', ')}
                        </TooltipContent>
                      </Tooltip>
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
