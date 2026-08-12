import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileBracesCorner, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api } from '@/lib/api'
import { fileKeys, filesQuery } from '@/lib/queries/files'
import { profilesQuery } from '@/lib/queries/profiles'
import { modulesQuery } from '@/lib/queries/modules'
import { artifactUses } from '@/lib/profiles'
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

  const { data: files, isLoading } = useQuery(filesQuery())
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

  const columns = manager ? 6 : 5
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
            <code className="text-xs">source = "konfig://&lt;name&gt;"</code>. filled by a git
            source sync from the repo's <code className="text-xs">files/</code> directory.
          </>
        }
      />

      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search artifacts">
          <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground sm:ml-2">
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
              {manager && <TableHead className="w-10" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={columns} />}

            {!isLoading && all.length === 0 && (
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
                  <RowFill>
                    <code className="text-xs text-muted-foreground">{file.hash}</code>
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
                  {manager && (
                    <TableCell className="text-right">
                      <ConfirmDialog
                        trigger={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`delete ${file.name}`}
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="size-4" />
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
