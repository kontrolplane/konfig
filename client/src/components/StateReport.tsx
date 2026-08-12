import { cn } from '@/lib/utils'

// Classify a report line's verdict from the text after "<resource>: ". managed
// (unchanged) is the healthy steady state, applied/would-change are changes
// (real or previewed), failed and skipped are problems. Colours match the
// state overview so the two views read the same.
function classify(rest: string): { label: string; className: string } {
  const l = rest.toLowerCase()
  if (l.startsWith('failed'))
    return { label: 'failed', className: 'bg-destructive/10 text-destructive' }
  if (l.startsWith('skipped'))
    return { label: 'skipped', className: 'bg-amber-500/10 text-amber-600 dark:text-amber-500' }
  if (l.startsWith('would'))
    return { label: 'would change', className: 'bg-blue-500/10 text-blue-600 dark:text-blue-500' }
  if (l === 'unchanged' || l.startsWith('unchanged ') || l.startsWith('unchanged('))
    return { label: 'managed', className: 'bg-green-500/10 text-green-600 dark:text-green-500' }
  return { label: 'applied', className: 'bg-blue-500/10 text-blue-600 dark:text-blue-500' }
}

// A parsed report row: a resource with its verdict and optional detail (the
// parenthetical reason, e.g. a failure message), or a plain note line (a
// beacon count, a no-op line) that is not per-resource.
interface ReportRow {
  resource?: string
  label?: string
  className?: string
  detail?: string
  note?: string
}

function parse(text: string): { summary?: string; rows: ReportRow[] } {
  let summary: string | undefined
  const rows: ReportRow[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    if (line.toLowerCase().startsWith('summary:')) {
      summary = line.replace(/^summary:\s*/i, '')
      continue
    }
    const idx = line.indexOf(': ')
    const id = idx === -1 ? '' : line.slice(0, idx)
    // A resource line is "<type>.<name>: <verdict>"; anything else (beacons,
    // no-op) is a plain note.
    if (idx === -1 || !id.includes('.')) {
      rows.push({ note: line })
      continue
    }
    const rest = line.slice(idx + 2)
    const { label, className } = classify(rest)
    const open = rest.indexOf('(')
    const detail = open >= 0 ? rest.slice(open + 1, rest.lastIndexOf(')')) : ''
    rows.push({ resource: id, label, className, detail })
  }
  return { summary, rows }
}

// Renders a per-resource converge/dry-run report as a clean list: each resource
// with a coloured verdict badge and, for a failure or skip, the reason beneath.
// `tone` tints the border when the run failed overall.
export function StateReport({
  text,
  tone = 'muted',
  className,
}: {
  text: string
  tone?: 'muted' | 'failed'
  className?: string
}) {
  const { summary, rows } = parse(text)

  return (
    <div
      className={cn(
        'overflow-auto rounded-lg border',
        tone === 'failed' ? 'border-destructive/30' : 'border-border',
        className,
      )}
    >
      {summary && (
        <div className="border-b border-border bg-muted/40 px-4 py-2.5 text-xs font-medium">
          {summary}
        </div>
      )}
      <div className="divide-y divide-border">
        {rows.map((row, i) =>
          row.resource ? (
            <div key={i} className="space-y-1 px-4 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <code className="text-xs">{row.resource}</code>
                <span
                  className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium', row.className)}
                >
                  {row.label}
                </span>
              </div>
              {row.detail && (
                <div
                  className={cn(
                    'break-words font-mono text-[11px]',
                    row.label === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {row.detail}
                </div>
              )}
            </div>
          ) : (
            <div key={i} className="px-4 py-2.5 text-xs text-muted-foreground">
              {row.note}
            </div>
          ),
        )}
      </div>
    </div>
  )
}
