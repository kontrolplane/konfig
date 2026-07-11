import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileText, GitBranch, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { api } from '@/lib/api'
import { fileKeys, filesQuery, gitSourceQuery } from '@/lib/queries/files'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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

  const { data: files, isLoading } = useQuery(filesQuery())
  const { data: gitSource } = useQuery(gitSourceQuery())

  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [repo, setRepo] = useState('')
  const [branch, setBranch] = useState('')

  const invalidateFiles = () => queryClient.invalidateQueries({ queryKey: fileKeys.all })
  const invalidateGit = () => queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })

  const upload = useMutation({
    mutationFn: () => api.files.put(name.trim(), content),
    onSuccess: () => {
      invalidateFiles()
      setName('')
      setContent('')
      toast.success('artifact uploaded')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not upload'),
  })

  const remove = useMutation({
    mutationFn: (n: string) => api.files.remove(n),
    onSuccess: () => {
      invalidateFiles()
      toast.success('artifact deleted')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete'),
  })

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
    onSuccess: (result) => {
      invalidateFiles()
      invalidateGit()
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">files</h1>
        <p className="text-sm text-muted-foreground">
          artifacts a <code className="text-xs">file</code> resource references with{' '}
          <code className="text-xs">source = "konfig://&lt;name&gt;"</code>.
        </p>
      </div>

      {/* Git source */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <GitBranch className="size-4" /> git source
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {gitSource ? (
            <div className="space-y-2 text-sm">
              <div>
                <code className="text-xs">{gitSource.repo}</code>{' '}
                <span className="text-muted-foreground">({gitSource.branch})</span>
              </div>
              <div className="text-muted-foreground">
                {gitSource.last_synced_at
                  ? `last synced ${new Date(gitSource.last_synced_at).toLocaleString()}`
                  : 'not yet synced'}
                {gitSource.last_sha && ` @ ${gitSource.last_sha.slice(0, 7)}`}
              </div>
              {gitSource.last_error && (
                <div className="text-destructive text-xs">{gitSource.last_error}</div>
              )}
              {manager && (
                <div className="flex gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => syncGit.mutate()}
                    disabled={syncGit.isPending}
                  >
                    <RefreshCw className={syncGit.isPending ? 'animate-spin' : ''} /> sync now
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => removeGit.mutate()}>
                    remove
                  </Button>
                </div>
              )}
            </div>
          ) : manager ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                placeholder="https://github.com/org/config.git"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
              />
              <Input
                placeholder="main"
                className="sm:w-32"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              />
              <Button onClick={() => setGit.mutate()} disabled={!repo.trim() || setGit.isPending}>
                point at repo
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">no git source configured.</p>
          )}
        </CardContent>
      </Card>

      {/* Upload */}
      {manager && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Plus className="size-4" /> upload artifact
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input
              placeholder="name (e.g. motd or traefik/traefik.yml)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Textarea
              placeholder="file content"
              className="font-mono text-xs"
              rows={6}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
            <Button onClick={() => upload.mutate()} disabled={!name.trim() || upload.isPending}>
              upload
            </Button>
          </CardContent>
        </Card>
      )}

      {/* List */}
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>size</TableHead>
              <TableHead>hash</TableHead>
              {manager && <TableHead className="w-10" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={4} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!files || files.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <FileText className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no artifacts yet</p>
                      <p className="text-sm text-muted-foreground">
                        upload a file or point at a git repo to fill the store.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              files?.map((file) => (
                <TableRow key={file.id}>
                  <TableCell className="px-4 py-3 font-medium">{file.name}</TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {formatBytes(file.size)}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    <code className="text-xs">{file.hash.slice(0, 12)}</code>
                  </TableCell>
                  {manager && (
                    <TableCell className="px-4 py-3">
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => remove.mutate(file.name)}
                        aria-label={`delete ${file.name}`}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
