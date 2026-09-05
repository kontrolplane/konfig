import { useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon } from 'lucide-react'
import { controlplaneVersionQuery } from '@/features/settings/queries'
import { compareBuilds, consoleBuild, shortCommit } from '@/features/settings/version'
import { SettingsSection } from '@/components/SettingsSection'
import { Badge } from '@/components/ui/badge'

// What is running, on both sides.
//
// The console and the controlplane are deployed separately — the compose stack
// serves the console from a vite container — so they can and do drift apart, and
// nothing said so. The symptom of that drift is not an error: the console asks
// for a field the older controlplane does not send, gets undefined, and renders
// it. Saying which two builds are talking is the whole fix.

function BuildRow({ label, version, commit }: { label: string; version: string; commit: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm">{label}</span>
      <span className="text-right">
        <code className="text-sm">{version}</code>
        <span className="ml-2 font-mono text-xs text-muted-foreground">{commit}</span>
      </span>
    </div>
  )
}

export function BuildVersions() {
  const { data: controlplane, isError } = useQuery(controlplaneVersionQuery())
  const verdict = compareBuilds(consoleBuild, controlplane)

  return (
    <SettingsSection
      title="build"
      description="which console and which controlplane are talking to each other."
    >
      <div className="divide-y divide-border">
        <BuildRow
          label="console"
          version={consoleBuild.version}
          commit={shortCommit(consoleBuild)}
        />
        <BuildRow
          label="controlplane"
          // A controlplane too old to serve /version at all is an answer rather
          // than a failure, and it reads as one: this predates the endpoint.
          version={isError ? 'not reported' : (controlplane?.version ?? '…')}
          commit={isError ? 'unknown' : shortCommit(controlplane)}
        />
        {controlplane?.platform && (
          <BuildRow
            label="platform"
            version={controlplane.platform}
            commit={controlplane.go ?? ''}
          />
        )}
      </div>

      {verdict.kind === 'skewed' && (
        <div className="mt-3 flex gap-2.5 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <p className="text-muted-foreground">
            these two builds do not match. a console newer than its controlplane asks for fields the
            older one does not send, which renders as blanks and zeroes rather than as an error —
            redeploy whichever is behind.
          </p>
        </div>
      )}

      {verdict.kind === 'matched' && (
        <p className="mt-3 text-sm text-muted-foreground">
          both sides report <Badge variant="secondary">{verdict.version}</Badge>.
        </p>
      )}

      {verdict.kind === 'unknown' && (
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

  return (
    <div className="mb-4 flex items-center gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
      <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning" />
      <span className="text-muted-foreground">
        this console was built against <code className="text-xs">{verdict.console}</code> and the
        controlplane reports <code className="text-xs">{verdict.controlplane}</code>. some fields
        may render empty until whichever is behind is redeployed.
      </span>
    </div>
  )
}
