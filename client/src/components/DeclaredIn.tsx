import { useQuery } from '@tanstack/react-query'
import { FolderGit2 } from 'lucide-react'
import { gitSourceQuery } from '@/features/files/queries'
import { HintTooltip } from '@/components/HintTooltip'
import { Skeleton } from '@/components/ui/skeleton'

// Where a read-only object is declared, and a link to it.
//
// The rule - profiles, values and modules are managed as code and cannot be
// written here - is asserted as prose on some list pages and nowhere on the
// detail pages, which is exactly where an operator is looking at a document
// wondering where the edit button went. One row turns that from a limitation
// into the product's argument: "declared in profiles/web.hcl · a1b2c3d", where
// the path is a real permalink to the commit the fleet is actually running.
//
// Pinned to the synced sha rather than to the branch, deliberately: the branch
// shows what the repo says now, and the question this row answers is what *this
// object* was reconciled from.

// permalink builds a forge URL for a path at a commit. GitHub and GitLab share
// the /blob/<ref>/<path> shape, which covers what konfig clones today; anything
// else gets no link rather than a wrong one.
//
// Normalise the clone URL: strip a trailing .git and an ssh-style prefix.
export function permalink(repo: string, sha: string, path: string): string | undefined {
  if (!repo || !sha || !path) return undefined

  let base = repo.replace(/\.git$/, '')
  const ssh = base.match(/^git@([^:]+):(.+)$/)
  if (ssh) base = `https://${ssh[1]}/${ssh[2]}`
  if (!base.startsWith('http')) return undefined
  if (!/github\.com|gitlab\./.test(base)) return undefined

  return `${base}/blob/${sha}/${path}`
}

// Without a path there are two different situations, and only one of them is
// worth saying nothing about.
//
// If there is no git source at all, the object was created through the api and
// "declared in your git source" would be a lie - so the row stays hidden. But if
// a source IS connected, the object came from it; all that is missing is the
// path column, which an object predating it has not been re-synced to fill.
// Returning null for both meant the values detail page - where no type carries a
// document path yet - showed nothing at all, and an operator hunting for the
// edit button got no answer on the one page that most needed to give one. The
// rule still holds without the filename, so say the part that is true.
export function DeclaredIn({ path }: { path?: string }) {
  const { data: source, isPending } = useQuery(gitSourceQuery())

  // Nothing is connected, so there is nowhere to send anyone.
  if (!path && !isPending && !source) return null

  const sha = source?.last_sha ?? ''
  const href = path ? permalink(source?.repo ?? '', sha, path) : undefined

  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-ui text-muted-foreground">
      <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
      declared in{' '}
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          // prose-link, not a fourth hand-written variant of it: `underline
          // decoration-border underline-offset-4 hover:decoration-foreground`
          // is what the shared utility exists to stop. focus-ring for the same
          // reason - without it this anchor fell back to the UA outline and
          // read as a different weight from everything tabbed before it.
          className="focus-ring prose-link rounded-sm font-mono"
        >
          {path}
        </a>
      ) : path ? (
        <code className="font-mono">{path}</code>
      ) : (
        // No filename to name, so name the source instead. Still the sentence
        // the row exists to say: this came from the repository, and that is
        // where it changes.
        <span>your git source</span>
      )}
      {/* A fixed-width placeholder rather than nothing: the query resolves after
          first paint, and without this the chip appeared mid-sentence and
          reflowed the line under the reader on every detail-page mount. */}
      {isPending && (
        <>
          <span aria-hidden>·</span>
          <Skeleton className="h-3.5 w-24" />
        </>
      )}
      {sha && (
        <>
          <span aria-hidden>·</span>
          {/* The commit the fleet is running, not the branch tip: those differ
              exactly when someone is mid-merge, which is when it matters.
              The full sha goes through the console's own tooltip rather than a
              native `title`, which is keyboard-unreachable and would stack a
              second, unstyled browser tooltip beside the styled one. */}
          <HintTooltip hint={sha} underline={false}>
            synced at {sha.slice(0, 7)}
          </HintTooltip>
        </>
      )}
      <span aria-hidden>·</span>
      <span>edit it there, not here</span>
    </p>
  )
}
