import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, FolderGit2, Lock } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { fileKeys } from '@/features/files/queries'
import { redactedRepo } from '@/features/source/repo'
import { EmptyState } from '@/components/List'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

// The whole page, for an organisation with nothing linked yet: what a git
// source is, and the one action that matters.
//
// It owns its own form state and mutation rather than taking them from the view
// because it is the only thing on screen when it renders - there is no second
// reader of "what is typed in the repository box" - and because leaving them in
// the view meant two `useState`s and a mutation lived on the loaded page too,
// where nothing could reach them.
export function ConnectSource({ manager }: { manager: boolean }) {
  const queryClient = useQueryClient()
  const [repo, setRepo] = useState('')
  const [branch, setBranch] = useState('')

  const setGit = useMutation({
    mutationFn: () => api.gitSource.set(repo.trim(), branch.trim() || 'main'),
    onSuccess: () => {
      // By prefix, off the factory: `fileKeys.gitSource` is the entry every
      // surface that reads the source shares, and a key written out by hand
      // here compiles and then quietly never refreshes anything.
      queryClient.invalidateQueries({ queryKey: fileKeys.gitSource })
      setRepo('')
      setBranch('')
      // PUT /git-source records the repository; it does not clone it. The sync
      // that follows is the poller's, or the operator's from the button that
      // appears once this panel is replaced - so the success line says what
      // actually happened rather than implying the fleet is configured.
      toast.success('git source saved. nothing is synced until the first sync runs.')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save git source'),
  })

  // A url whose userinfo is a credential. Worth saying before it is stored:
  // GET /git-source answers this string to every member of the organisation,
  // not only to a manager, and the console cannot un-tell them.
  const credentialed = redactedRepo(repo.trim()) !== repo.trim()

  return (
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
              point konfig at a repository with a <code className="text-ui">konfig.hcl</code> at its
              root. every sync reconciles what it declares.
            </>
          }
        />

        {manager ? (
          <form
            className="w-full space-y-3 pt-2 text-left"
            onSubmit={(e) => {
              e.preventDefault()
              // The same guard the sync and the plan carry: a disabled default
              // button blocks implicit submission, and a second PUT landing
              // while the first is in flight would repoint the fleet twice.
              if (setGit.isPending) return
              if (repo.trim()) setGit.mutate()
            }}
          >
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="repo">repository</Label>
                {/* An address, not prose: no autocorrect, no spellcheck
                    squiggles under `kontrolplane`, and no phone capitalising
                    the scheme into `Https://`. Not type="url", which would
                    have the browser refuse an scp-style `git@github.com:org/
                    config.git` that git itself accepts. */}
                <Input
                  id="repo"
                  placeholder="https://github.com/org/config.git"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-describedby={credentialed ? 'repo-credential-warning' : undefined}
                />
              </div>
              <div className="space-y-1.5 sm:w-32">
                <Label htmlFor="branch">branch</Label>
                <Input
                  id="branch"
                  placeholder="main"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
            </div>

            {credentialed && (
              // Not a validation error and not a blocked submit: a token in the
              // url is how a private repo is cloned without an app, and the
              // operator may have no choice. It is a warning because of who
              // else can then read it.
              //
              // aria-describedby from the field points here, so the warning is
              // read with the field it is about rather than left for a screen
              // reader to stumble on below it.
              <Alert variant="warning" id="repo-credential-warning">
                <AlertTriangle aria-hidden />
                <AlertTitle>this url carries a credential</AlertTitle>
                <AlertDescription>
                  <p>
                    it is stored as typed and readable by every member of this organisation. a{' '}
                    <Link to="/documentation" hash="github-app" className="prose-link">
                      github app
                    </Link>{' '}
                    keeps the credential out of the url.
                  </p>
                </AlertDescription>
              </Alert>
            )}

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
                className="focus-ring inline-flex items-center gap-1.5 rounded-sm text-ui text-muted-foreground underline underline-offset-4 hover:text-foreground"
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
  )
}
