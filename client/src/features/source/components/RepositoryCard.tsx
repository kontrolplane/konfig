import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, ExternalLink, Lock } from 'lucide-react'

import { api } from '@/lib/api'
import type { GitSource } from '@/lib/api/types'
import { browseUrl, looksLikeAuthError, redactedRepo } from '@/features/source/repo'
import { DateTooltip } from '@/components/DateTooltip'
import { DetailCard, DetailSection } from '@/components/Detail'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

// The two tracks these rows share, and the reason this card does not use
// DetailRow.
//
// DetailRow is a flex row: `dt` and `dd` are both flex items with `min-w-0`, so
// flexbox shrinks them in proportion to their flex base sizes. The base size of
// the value here is the repository url's max-content - one unbroken ~120
// character token - which is several times the whole card, so the overflow the
// row has to absorb is enormous and the label's share of it is most of the
// label. In the render that was a `dt` crushed to three characters: the
// repository row read "rep / osit / ory" and the branch row read "bra / nch",
// at 560px *and* at the desktop width. The value was fine; it was the two words
// this console wrote itself that fell apart.
//
// A subgrid over a shared key track is the console's existing answer - see
// FACT_COLUMNS in features/agents/views/$agentId/View.tsx and the parameter
// contract in features/modules/views/Detail.tsx. `minmax(0,auto)` gives the key
// track its content width whenever there is room for it, and the `7rem` floor on
// the value track is what stops the starvation from pointing the other way.
//
// Rejected: capping the value's width so its flex base stops crushing the
// label. Any cap that helps at 560px (~200px) is far narrower than the ~700px
// this row has on a desktop, so the url would wrap into a thin ragged column
// beside empty space. Rejected: `whitespace-nowrap` on the label, which keeps
// the word whole by overflowing the shrunken `dt` into the value's box - proved
// in a probe, and it only looked right because the value happened to be
// right-aligned.
const REPO_COLUMNS = 'grid grid-cols-[minmax(0,auto)_minmax(7rem,1fr)]'

// One row of the card. The same `dt`/`dd` pair, baseline alignment, padding and
// right-aligned value as DetailRow, so this reads as the same instrument as
// every other detail card in the console; the track sizing is all that differs.
function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5 text-sm not-first:border-t not-first:border-border">
      <dt className="min-w-0 break-words text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  )
}

// What the controlplane holds about the repository, and how the last sync went.
//
// Split out of the view so the view is the five states and the mutations, and
// this is the reading of one object. `source` arrives non-null: whether there
// is a source at all is the view's branch, and passing a nullable object into
// here is how a page ends up reading a field off "no repository configured".
//
// Not rendered here on purpose: `source.webhook_secret`. It is the capability
// token in the org's webhook url, so anyone who can read it can trigger a sync;
// it comes down with this object and it stays off the page.
export function RepositoryCard({ source, manager }: { source: GitSource; manager: boolean }) {
  // The url an operator can follow, and the string the page is allowed to show.
  // They differ, and both differ from `source.repo`: see repo.ts.
  const url = browseUrl(source.repo)
  const repo = redactedRepo(source.repo)

  return (
    <>
      {source.last_error && (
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
                because this text is what the operator pastes into a ticket.
                This is also the only place the *reason* a sync failed is
                readable: the endpoint answers 502 and lib/api replaces every
                5xx body with a generic line, so the toast cannot carry it. */}
            <p className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed">
              {source.last_error}
            </p>
            {looksLikeAuthError(source.last_error) && source.github_installation_id === 0 && (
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
        <DetailCard listClassName={REPO_COLUMNS}>
          <Row label="repository">
            {/* Not `inline-flex`: with the url as a flex item beside a
                `shrink-0` icon, the anchor's shrink-to-fit width came out at
                max-content and the render cut the url off at the card's right
                edge - "…/kontrolplan", "…/infrastructu" - which is the one
                failure mode this page cannot have, since this string is what an
                operator copies to clone with. Inline, the url is ordinary text
                that wraps into the track and the icon trails its last
                characters.

                break-words, not the break-all this carried: a repository url is
                a structured identifier and breaks after its own `/` and `-`
                (§4), so the render now reads `…/kontrolplane-` / `platform/`
                rather than break-all's arbitrary `…/kontrolplan` / `ane-`. */}
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" className="hover:underline">
                <code className="break-words text-ui">{repo}</code>
                <ExternalLink
                  aria-hidden
                  className="ml-1 inline size-3 align-baseline text-muted-foreground"
                />
                {/* The icon is the only hint that this leaves the console. */}
                <span className="sr-only">opens in a new tab</span>
              </a>
            ) : (
              <code className="break-words text-ui">{repo}</code>
            )}
          </Row>
          <Row label="branch">
            {/* `code` is exempt from index.css' lowercasing, which is what a
                ref like `release/Q3` depends on. break-words rather than
                break-all: a ref is a structured identifier, and break-all split
                `…-On-Edge-Tier-…` as `On-E` / `dge-Tier` in the render when the
                `-` right beside it was a real break opportunity. */}
            <code className="break-words text-ui font-normal">{source.branch}</code>
          </Row>
          <Row label="last synced">
            {source.last_synced_at ? (
              <span className="font-normal">
                <DateTooltip date={source.last_synced_at} />
              </span>
            ) : (
              // "never" is not the same answer as a failed read: this page only
              // renders it once the source itself loaded, so it means the
              // controlplane has a repository it has not cloned yet.
              <span className="font-normal text-muted-foreground">never</span>
            )}
          </Row>
          <Row label="commit">
            {source.last_sha ? (
              // Abbreviated to stay on one line, with the full 40 characters
              // on hover: an operator comparing against the repo needs it.
              <code className="text-ui font-normal" title={source.last_sha}>
                {source.last_sha.slice(0, 7)}
              </code>
            ) : (
              <span className="font-normal text-muted-foreground">—</span>
            )}
          </Row>
          <Row label="access">
            {source.github_installation_id > 0 ? (
              <span className="inline-flex flex-wrap items-center justify-end gap-1.5 font-normal">
                <Lock aria-hidden className="size-3.5 text-muted-foreground" />
                github app #{source.github_installation_id}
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
              <span className="inline-flex flex-wrap items-center justify-end gap-1.5 font-normal text-muted-foreground">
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
          </Row>
        </DetailCard>
      </DetailSection>
    </>
  )
}
