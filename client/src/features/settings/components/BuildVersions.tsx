import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon } from 'lucide-react'
import { controlplaneVersionQuery } from '@/features/settings/queries'
import {
  buildDate,
  compareBuilds,
  consoleBuild,
  shortCommit,
  skewInstruction,
  type BuildInfo,
} from '@/features/settings/version'
import { copyToClipboard } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { SettingsSection } from '@/components/SettingsSection'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'

// What is running, on both sides.
//
// The console and the controlplane are deployed separately — the compose stack
// serves the console from a vite container — so they can and do drift apart, and
// nothing said so. The symptom of that drift is not an error: the console asks
// for a field the older controlplane does not send, gets undefined, and renders
// it. Saying which two builds are talking is the whole fix.

// One side, as a label and a right-hand column: the version over the muted line
// that qualifies it.
//
// `detail` is a slot rather than a `commit: string` prop because the commit is
// now a copy control, the dirty flag is a badge and the date is a tooltip, none
// of which fit in the single string this row used to concatenate.
function BuildRow({
  label,
  version,
  detail,
}: {
  label: string
  version: ReactNode
  detail?: ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm">{label}</span>
      <span className="flex flex-col items-end gap-0.5 text-right">
        {typeof version === 'string' ? <code className="text-sm">{version}</code> : version}
        {detail}
      </span>
    </div>
  )
}

// The commit, as something an operator can take away.
//
// This is the string that gets pasted into a ticket, and it was rendered as
// muted monospace text with no affordance at all; the console already ships a
// copy control on every code block and on the cluster detail rows. The click
// copies the *full* hash even though the row shows eight characters, because
// the short form is for reading and the long one is for searching.
function CommitHash({ build }: { build: BuildInfo }) {
  const short = shortCommit(build)
  if (short === 'unknown') return <span className="font-mono">unknown</span>

  return (
    <button
      type="button"
      aria-label={`copy commit ${build.commit}`}
      onClick={() => copyToClipboard(build.commit, 'commit copied')}
      className="focus-ring rounded-sm font-mono transition-colors hover:text-foreground"
    >
      {short}
    </button>
  )
}

// Everything that qualifies a version: which commit, whether that tree was
// dirty, and when it was built. The dirty flag is a badge rather than a
// parenthesis glued into the muted hash, because a build you cannot find in the
// repository is the most important thing on this card and it was the least
// visible. The date is here because on a development stack — both sides "dev",
// the skew check deliberately quiet — it is the only thing separating a fresh
// image from a three-week-old one.
function BuildDetail({ build }: { build: BuildInfo }) {
  const date = buildDate(build)

  return (
    <span className="flex items-center gap-1.5 text-ui text-muted-foreground">
      <CommitHash build={build} />
      {build.modified && (
        <Badge variant="outline" className="px-1 py-0 text-2xs">
          modified
        </Badge>
      )}
      {date && (
        <>
          <span aria-hidden>&middot;</span>
          <DateTooltip date={date} />
        </>
      )}
    </span>
  )
}

export function BuildVersions() {
  // `isPending` matters as much as the data here. Without it the first render
  // compared the console against an undefined controlplane, got "unknown", and
  // stated "one of these builds is unstamped, so there is nothing to compare"
  // next to a commit reading "unknown" — a confident, wrong verdict held for the
  // whole in-flight window and then swapped for the real one. A card that says
  // something false while loading is worse than one that says nothing yet.
  const { data: controlplane, isPending, isError } = useQuery(controlplaneVersionQuery())
  const verdict = compareBuilds(consoleBuild, controlplane)

  return (
    <SettingsSection
      // h2, so the page reads h1 (the page header) → h2 rather than skipping a
      // level into the card titles' default h3.
      titleAs="h2"
      title="build"
      description="which console and which controlplane are talking to each other."
    >
      <div className="divide-y divide-border">
        <BuildRow
          label="console"
          version={consoleBuild.version}
          detail={<BuildDetail build={consoleBuild} />}
        />
        <BuildRow
          label="controlplane"
          // A controlplane too old to serve /version at all is an answer rather
          // than a failure, and it reads as one: this predates the endpoint.
          // In flight it is neither, so the slots hold placeholders shaped like
          // what is coming instead of a value that is about to be replaced.
          version={
            isPending ? (
              <Skeleton className="h-4 w-20" />
            ) : isError ? (
              'not reported'
            ) : (
              (controlplane?.version ?? 'not reported')
            )
          }
          detail={
            isPending ? (
              <Skeleton className="h-3 w-28" />
            ) : isError || !controlplane ? (
              <span className="font-mono text-ui text-muted-foreground">unknown</span>
            ) : (
              <BuildDetail build={controlplane} />
            )
          }
        />
        {controlplane?.platform && (
          <BuildRow
            label="platform"
            version={controlplane.platform}
            detail={
              controlplane.go && (
                <span className="font-mono text-ui text-muted-foreground">{controlplane.go}</span>
              )
            }
          />
        )}
      </div>

      {/* Alert rather than the hand-typed `border-warning/30 bg-warning/5` block
          this used to be: that string is byte-for-byte the warning variant, and
          the variant exists because these blocks had drifted across pages.
          role="status" because the box appears after an async fetch rather than
          being on screen when the page renders. */}
      {!isPending && verdict.kind === 'skewed' && (
        <Alert variant="warning" role="status" className="mt-3">
          <AlertTriangleIcon />
          <AlertTitle>builds do not match</AlertTitle>
          <AlertDescription>
            <p>
              a console newer than its controlplane asks for fields the older one does not send,
              which renders as blanks and zeroes rather than as an error —{' '}
              {skewInstruction(verdict)}
            </p>
          </AlertDescription>
        </Alert>
      )}

      {!isPending && verdict.kind === 'matched' && (
        <p className="mt-3 text-sm text-muted-foreground">
          {/* A version is data, not chrome: inside a Badge it went through the
              lowercase rule and rendered a v1.5.0-RC1 build as v1.5.0-rc1. The
              rows above already get this right by using <code>. */}
          both sides report <code className="text-ui">{verdict.version}</code>.
        </p>
      )}

      {!isPending && isError && (
        <p className="mt-3 text-sm text-muted-foreground">
          this controlplane does not answer for its build, so there is nothing to compare. it
          predates the endpoint the console asks.
        </p>
      )}

      {!isPending && !isError && verdict.kind === 'unknown' && (
        <p className="mt-3 text-sm text-muted-foreground">
          one of these builds is unstamped, so there is nothing to compare. a development stack is
          legitimately mixed, which is why this stays quiet rather than warning on every load.
        </p>
      )}
    </SettingsSection>
  )
}

// The skew warning, for a place an operator passes through rather than visits.
// It renders nothing at all unless both builds named themselves and disagreed,
// which is what keeps it from becoming furniture.
export function BuildSkewBanner() {
  const { data: controlplane } = useQuery(controlplaneVersionQuery())
  const verdict = compareBuilds(consoleBuild, controlplane)

  if (verdict.kind !== 'skewed') return null

  // Same Alert as the settings card, for the same reason: this was the second
  // hand-typed copy of the warning variant, with its own padding and no role at
  // all — and it pops into the dashboard after a fetch, so nothing announced it.
  return (
    <Alert variant="warning" role="status" className="mb-4">
      <AlertTriangleIcon />
      <AlertTitle>builds do not match</AlertTitle>
      <AlertDescription>
        <p>
          this console was built against <code className="text-ui">{verdict.console}</code> and the
          controlplane reports <code className="text-ui">{verdict.controlplane}</code>. some fields
          may render empty until this is fixed — {skewInstruction(verdict)}
        </p>
      </AlertDescription>
    </Alert>
  )
}
