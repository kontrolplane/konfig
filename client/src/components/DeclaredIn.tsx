import { useQuery } from '@tanstack/react-query'
import { FolderGit2 } from 'lucide-react'
import { gitSourceQuery } from '@/features/files/queries'
import { HintTooltip } from '@/components/HintTooltip'
import { permalink } from '@/components/declared-in'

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

// No path means the object predates the column and has not been re-synced, or
// there is no git source at all. Saying nothing is better than guessing.
export function DeclaredIn({ path }: { path?: string }) {
  const { data: source } = useQuery(gitSourceQuery())

  if (!path) return null

  const sha = source?.last_sha ?? ''
  const href = permalink(source?.repo ?? '', sha, path)

  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-ui text-muted-foreground">
      <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
      declared in{' '}
      {/* min-w-0 + break-words on both branches: a templated path or a
          fully-qualified module name is one unbroken token, and as a flex child
          at min-width:auto it was pinned to its own content width and pushed the
          row past the detail column.
          break-words, not the break-all this carried. A typical `profiles/web.hcl`
          is one line under either, but the deep path was rendered as
          `environments/production/eu-central-1/profi`/`les/web-tier-prod.hcl` -
          a segment sliced in half with its own `/` one character away. WebKit
          treats a hyphen as a break opportunity and `/`, `.` and `_` as none, so
          break-words breaks this path after `web-` and keeps every segment
          readable; min-w-0 is still what lets it yield at all.
          data-verbatim because a git path is data - `Modules/Nginx.hcl` is a
          different file from `modules/nginx.hcl`, and this row's whole claim is
          that the path is real enough to click. */}
      {href ? (
        <a
          data-verbatim
          href={href}
          target="_blank"
          rel="noreferrer"
          className="focus-ring min-w-0 rounded-sm font-mono break-words underline decoration-border underline-offset-4 hover:decoration-foreground"
        >
          {path}
          {/* The link leaves the console for the forge in a new tab, which a
              sighted operator infers from the url and a screen reader user
              otherwise learns only after focus has gone somewhere else. */}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <code data-verbatim className="min-w-0 font-mono break-words">
          {path}
        </code>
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
