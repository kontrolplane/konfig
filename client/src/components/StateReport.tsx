import { cn } from '@/lib/utils'

// Colour a converge/dry-run report line by its verdict, so a partial run
// distinguishes what changed (amber) from what failed (destructive) instead of
// reading as one undifferentiated block. The `summary:` header reads as neutral
// emphasis; no-ops recede.
export function reportLineClass(line: string): string {
  const l = line.toLowerCase()
  if (l.startsWith('summary:')) return 'font-medium text-foreground'
  if (l.includes('failed') || l.includes('error') || l.includes('skipped'))
    return 'text-destructive'
  if (
    l.includes('would change') ||
    l.includes('would install') ||
    l.includes('changed') ||
    l.includes('installed') ||
    l.includes('restarted')
  )
    return 'text-amber-600 dark:text-amber-500'
  if (l.includes('unchanged')) return 'text-muted-foreground'
  return ''
}

// Renders a per-resource state report with each line coloured by its verdict.
// `tone` sets the surface: `failed` tints it when the run failed overall.
export function StateReport({
  text,
  tone = 'muted',
  className,
}: {
  text: string
  tone?: 'muted' | 'failed'
  className?: string
}) {
  return (
    <pre
      className={cn(
        'overflow-auto rounded-lg p-3 font-mono text-xs',
        tone === 'failed' ? 'bg-destructive/10' : 'bg-muted/50',
        className,
      )}
    >
      {text.split('\n').map((line, i) => (
        <div key={i} className={reportLineClass(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}
