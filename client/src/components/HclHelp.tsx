// Help shown under an HCL document editor: which template variables interpolate
// into the document, plus the one non-idempotent footgun (an unguarded command
// re-runs every converge). `params` is only available inside a module.
export function HclHelp({ params = false }: { params?: boolean }) {
  return (
    <p className="text-[13px] text-muted-foreground">
      interpolate <code>${'{hostname}'}</code>, <code>${'{os}'}</code>, <code>${'{arch}'}</code> and
      any custom facts; <code>${'{value.<key>}'}</code> for value data
      {params && (
        <>
          ; <code>${'{params.<name>}'}</code> for include arguments
        </>
      )}
      . a <code>command</code> re-runs on every converge unless guarded with <code>creates</code>,{' '}
      <code>unless</code>, or <code>onlyif</code> — guard it so it runs the same every time.
    </p>
  )
}
