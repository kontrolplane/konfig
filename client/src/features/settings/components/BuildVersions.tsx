import { useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon, Copy, RefreshCw } from 'lucide-react'
import { isApiError, isTransportError } from '@/lib/api'
import { cn, copyToClipboard } from '@/lib/utils'
import { controlplaneVersionQuery } from '@/features/settings/queries'
import {
  buildSummary,
  compareBuilds,
  consoleBuild,
  isLocalBuild,
  readBuilds,
  reportedVersion,
  shortCommit,
  type BuildInfo,
  type ControlplaneRead,
  type FailureReason,
} from '@/features/settings/version'
import { SettingsSection } from '@/components/SettingsSection'
import { subtextClass } from '@/components/typography'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

// What is running, on both sides.
//
// The console and the controlplane are deployed separately — the compose stack
// serves the console from a vite container — so they can and do drift apart, and
// nothing said so. The symptom of that drift is not an error: the console asks
// for a field the older controlplane does not send, gets undefined, and renders
// it. Saying which two builds are talking is the whole fix.

// Which of §1's failure readings this error is. `isTransportError` is the
// distinction that matters: "the console never reached the controlplane" is a
// different sentence from "the controlplane answered and could not tell us",
// and before ApiError carried `kind` both arrived here as an unreadable
// TypeError and were reported as the same thing.
function failureReason(error: unknown): FailureReason {
  if (isTransportError(error)) return 'unreachable'
  if (isApiError(error) && error.status === 404) return 'not-served'
  return 'refused'
}

function BuildRow({
  label,
  version,
  commit,
  pending,
}: {
  label: string
  version: string
  commit: string
  // The controlplane's row while the request is in flight. A skeleton in the
  // row's own shape rather than the old '…' placeholder, which was a version
  // string the console invented and put in the column where versions go.
  pending?: boolean
}) {
  return (
    // items-start, not items-baseline. An inline-block's baseline is its *last*
    // line, so once the two halves below became inline-blocks the label aligned
    // with the bottom of a wrapped value: at 300px "console" sat beside the
    // third of four lines and "platform" beside the third of six. Aligning the
    // tops puts the label beside the first line of the thing it labels, and
    // both halves are text of the same size, so a one-line row - which is every
    // row at any width this console is used at - renders exactly as it did.
    <div className="flex items-start justify-between gap-4 py-1.5">
      {/* shrink-0: the value beside it breaks mid-string when it has to, so the
          label must not be the thing that wraps - "controlplane" split over two
          lines reads as a different word. */}
      <span className="shrink-0 text-sm">{label}</span>
      {pending ? (
        <span className="flex items-center gap-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-16" />
        </span>
      ) : (
        // min-w-0 so this half shrinks instead of pushing the row past the
        // card, and break-words so the strings in it wrap: a go version, a
        // platform triple, a pseudo-version are all longer than this column at
        // a narrow width. tabular-nums so the digits line up down the column
        // rather than jittering between rows.
        //
        // break-words and not break-all, which is what both halves carried.
        // Rendered at 360px, break-all shredded every one of them at whatever
        // character happened to land at the edge: "(modi / fied)", "glibc 2.3 /
        // 9)", "X:rangefunc,sy / nctest", and a commit whose last character sat
        // alone on its own line. Each of these strings has real break
        // opportunities in it - spaces, slashes, hyphens - and normal wrapping
        // takes those first, so a fragment is a whole token rather than a
        // syllable. break-word still splits a genuinely unbreakable run when it
        // would otherwise overflow, which is the case this column was reaching
        // for.
        //
        // inline-block + max-w-full on each half, so the two never share a
        // wrapped line. They are two independent tokens, and as plain inlines
        // the commit continued on whatever line the version's last fragment
        // ended on: at a 300px container the console row read "9f2c4a7e1b83
        // 9f2c4 / a7e (modified)" - the version whole, the commit cut in half
        // by the version's length - and the controlplane row put a lone "-" on
        // a line of its own. As atomic inlines the version takes the line (or
        // lines) it needs and the commit drops below it, while on a wide row
        // both are narrower than the space and still sit side by side, which is
        // the compact reading this card wants.
        <span className="min-w-0 text-right">
          <code className="inline-block max-w-full text-sm break-words tabular-nums">
            {version}
          </code>
          <span
            className={cn(
              subtextClass,
              'ml-2 inline-block max-w-full font-mono break-words tabular-nums',
            )}
          >
            {commit}
          </span>
        </span>
      )}
    </div>
  )
}

// `build` defaults to the stamped console build and is a prop for one reason:
// tests run without a document, so there is no index.html <meta> to read and
// every test gets the local "dev" build - every rendered reading collapses to
// "unstamped".
// The three readings that matter are unreachable from outside otherwise.
export function BuildVersions({ build = consoleBuild }: { build?: BuildInfo } = {}) {
  const { data, error, isPending, isError, isFetching, refetch } = useQuery(
    controlplaneVersionQuery(),
  )

  // §1's order, resolved once: in flight, then failed, then what was answered.
  const read: ControlplaneRead = isPending
    ? { status: 'pending' }
    : isError
      ? { status: 'failed', reason: failureReason(error) }
      : { status: 'answered', build: data }
  const controlplane = read.status === 'answered' ? read.build : undefined
  const reading = readBuilds(build, read)

  return (
    <SettingsSection
      title="build"
      description="which console and which controlplane are talking to each other."
      titleAs="h2"
    >
      {/* One announcement for the whole surface, not one per skeleton: the two
          grey bars below are decoration (ui/skeleton is aria-hidden) and a
          screen reader should hear that the console is asking, once. */}
      {read.status === 'pending' && (
        <span role="status" className="sr-only">
          asking the controlplane which build it is
        </span>
      )}

      <div className="divide-y divide-border" aria-busy={read.status === 'pending'}>
        <BuildRow label="console" version={reportedVersion(build)} commit={shortCommit(build)} />
        <BuildRow
          label="controlplane"
          // The row states what the console was told, and "not reported" covers
          // every way of not being told: it is the same cell whether the request
          // failed, the endpoint does not exist, or the answer named no version.
          // Which of those it was is the sentence below, where there is room to
          // say it — a version column is not the place to explain a failure.
          version={read.status === 'answered' ? reportedVersion(controlplane) : 'not reported'}
          commit={read.status === 'answered' ? shortCommit(controlplane) : 'unknown'}
          pending={read.status === 'pending'}
        />
        {typeof controlplane?.platform === 'string' && controlplane.platform !== '' && (
          <BuildRow
            label="platform"
            version={controlplane.platform}
            commit={typeof controlplane.go === 'string' ? controlplane.go : ''}
          />
        )}
      </div>

      {/* The one case worth a warning, and the only one that raises a coloured
          panel. Alert's `warning` variant rather than the hand-rolled
          border-warning/30 bg-warning/5 row this used to carry: the same design,
          typed once, and the console's other three alert-shaped panels already
          come from here. */}
      {reading.kind === 'skewed' && (
        <Alert variant="warning" className="mt-3">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>these two builds do not match</AlertTitle>
          <AlertDescription>
            <p>
              a console newer than its controlplane asks for fields the older one does not send,
              which renders as blanks and zeroes rather than as an error — redeploy whichever is
              behind.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {reading.kind === 'matched' && (
        <p className={cn(subtextClass, 'mt-3')}>
          {/* data-verbatim: [data-slot='badge'] is one of index.css's
              lowercasing selectors and a version is not our word. "v3.7.13-RC2"
              rendered as "v3.7.13-rc2" names a tag that does not exist, on the
              panel an operator reads to find out which build they are running.

              shape="block" for the same reason, one layer down. The default
              `pill` is w-fit (max-content) and whitespace-nowrap, which is
              right for one short word and wrong for a wire string: a go
              pseudo-version is 33 characters, and at a 300px container this
              badge was wider than the card. Card is overflow-hidden, so it did
              not spill - it was *clipped*, rendering
              "v0.0.0-20260914081422-9f2c4a7e" with the last four characters cut
              off at the card's edge and nothing to say they were there. A
              version silently shortened on the panel an operator consults to
              find out which build they are running is the worst reading this
              card has. `block` caps it at max-w-full and wraps it instead. */}
          both sides report{' '}
          <Badge data-verbatim shape="block" variant="secondary" className="tabular-nums">
            {reading.version}
          </Badge>
          .
        </p>
      )}

      {reading.kind === 'unknown' && (
        <p className={cn(subtextClass, 'mt-3')}>
          one of these builds is unstamped, so there is nothing to compare. a development stack is
          legitimately mixed, which is why this stays quiet rather than warning on every load.
        </p>
      )}

      {/* A controlplane that does not serve /version is an answer rather than a
          failure — it predates the endpoint — so it reads as one and raises
          nothing. It is still not agreement, which is the whole point of
          keeping it a separate sentence from the one above. */}
      {reading.kind === 'not-served' && (
        <p className={cn(subtextClass, 'mt-3')}>
          this controlplane does not answer /version, so it predates this check and cannot name its
          build. nothing was compared.
        </p>
      )}

      {/* The reading this component exists to get right. A skew check that says
          "nothing to compare, a development stack is legitimately mixed" because
          the request failed is claiming to have looked; one that says the builds
          agree would send an operator chasing a missing field anywhere but here.
          Both failures say plainly that the comparison did not happen. */}
      {(reading.kind === 'unreachable' || reading.kind === 'refused') && (
        <Alert variant="destructive" className="mt-3">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>the controlplane's build could not be read</AlertTitle>
          <AlertDescription>
            <p>
              {reading.kind === 'unreachable'
                ? 'the request to the controlplane did not arrive, so the two builds were not compared. this is not a report that they agree.'
                : 'the controlplane answered, but not with a build it could name, so the two builds were not compared. this is not a report that they agree.'}
            </p>
            {/* Re-asks the one read this card owns; reloading the page to do it
                also resets the operator's place in it. */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-busy={isFetching}
            >
              <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : ''} />
              {isFetching ? 'retrying…' : 'try again'}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Said separately from the verdict, because it is a different fact and it
          modifies either answer: two sides can report the same version and run
          different code if one of them was built from a dirty tree. Deliberately
          not folded into the skew warning - the operator holding the modified
          checkout is the one who made it, and warning them about their own
          working tree is how a check becomes furniture. */}
      {(isLocalBuild(build) || isLocalBuild(controlplane)) && (
        <p className={cn(subtextClass, 'mt-2')}>
          a build marked modified was made from a working tree with uncommitted changes: it is a
          local build, and its version names a release its code is not.
        </p>
      )}

      {/* The card is what a bug report needs, and reading two versions and two
          hashes off a screen into an issue is where they get transposed. Held
          back while the controlplane is still being asked, so the clipboard
          never gets a "not reported" that was really "not yet". A failed read
          still offers it: "not reported" is then the truth, and the console's
          half is worth having on its own. */}
      {read.status !== 'pending' && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => copyToClipboard(buildSummary(build, controlplane), 'build details copied')}
        >
          <Copy aria-hidden />
          copy build details
        </Button>
      )}
    </SettingsSection>
  )
}

// The skew warning, for a place an operator passes through rather than visits.
// It renders nothing at all unless both builds named themselves and disagreed,
// which is what keeps it from becoming furniture.
//
// Deliberately `compareBuilds` and not `readBuilds`: this is the one surface
// where an in-flight or failed /version really is nothing to show. The dashboard
// has its own §1 readings for the six reads it owns, and a banner across the top
// of them saying the console could not check its own version number would be
// noise over pages that are already reporting the same outage.
export function BuildSkewBanner({ build = consoleBuild }: { build?: BuildInfo } = {}) {
  const { data: controlplane } = useQuery(controlplaneVersionQuery())
  const verdict = compareBuilds(build, controlplane)

  if (verdict.kind !== 'skewed') return null

  return (
    <Alert variant="warning" className="mb-4">
      <AlertTriangleIcon aria-hidden />
      <AlertTitle>the console and the controlplane are different builds</AlertTitle>
      <AlertDescription>
        {/* The versions sit in <code>, which index.css exempts from the
            lowercasing rules, so a tag keeps the case it was cut with. */}
        <p>
          this console was built against <code className="text-ui">{verdict.console}</code> and the
          controlplane reports <code className="text-ui">{verdict.controlplane}</code>. some fields
          may render empty until whichever is behind is redeployed.
        </p>
      </AlertDescription>
    </Alert>
  )
}
