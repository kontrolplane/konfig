import { Card } from '@/components/ui/card'

// A tiled key/value map: how the agent overview shows host facts. Tiles wrap into
// as many columns as the width allows, and each value truncates with the full
// text on hover — right for short facts, where the label carries the meaning.
export function KeyValueGrid({ entries }: { entries: { label: string; value: string }[] }) {
  return (
    <Card className="p-4">
      <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {entries.map((entry) => (
          <div
            key={entry.label}
            className="flex items-baseline justify-between gap-3 rounded-md bg-muted/40 px-3 py-2"
          >
            <dt className="shrink-0 text-xs text-muted-foreground" title={entry.label}>
              {entry.label}
            </dt>
            <dd className="truncate font-mono text-[13px]" title={entry.value}>
              {entry.value}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
