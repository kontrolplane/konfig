import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileBracesCorner, FolderGit2, Layers, Server, Trash2 } from 'lucide-react'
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
import { Button } from '@/components/ui/button'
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
  const { data: gitSource } = useQuery(gitSourceQuery())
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

  const canDelete = manager && !gitManaged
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
        <ListSearch value={search} onChange={setSearch} placeholder="search artifacts">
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
                  <TableCell className="font-medium">{file.name}</TableCell>
                  {/* A sha256 is 64 characters: it truncates to keep the row one
                      line, with the whole digest still readable on hover for
                      comparing against what the agent reports. */}
                  <RowFill>
                    <code className="text-ui text-muted-foreground" title={file.hash}>
                      {file.hash}
                    </code>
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
