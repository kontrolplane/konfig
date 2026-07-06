import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

// An ordered list of key/value pairs. Kept as an array (not a Record) so typing
// a key that briefly collides or is empty doesn't drop the row. Callers that
// persist a Record convert via entriesToRecord / recordToEntries below.
export type Pair = { key: string; value: string }

export function recordToEntries(record: Record<string, string> | undefined): Pair[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ key, value }))
}

// Last write wins on a duplicate key; blank keys are dropped.
export function entriesToRecord(pairs: Pair[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { key, value } of pairs) {
    const k = key.trim()
    if (k) out[k] = value
  }
  return out
}

// A controlled editor for rows of {key, value}. Reused for value data, module
// parameters, and include args — the labels differ, the mechanics don't. When
// `valueOptional` is set the value input is not required for a row to count.
export function KeyValueEditor({
  value,
  onChange,
  disabled,
  keyPlaceholder = 'key',
  valuePlaceholder = 'value',
  addLabel = 'add row',
  emptyText = 'no rows.',
}: {
  value: Pair[]
  onChange: (pairs: Pair[]) => void
  disabled?: boolean
  keyPlaceholder?: string
  valuePlaceholder?: string
  addLabel?: string
  emptyText?: string
}) {
  const update = (index: number, next: Pair) =>
    onChange(value.map((p, i) => (i === index ? next : p)))
  const add = () => onChange([...value, { key: '', value: '' }])
  const removeRow = (index: number) => onChange(value.filter((_, i) => i !== index))

  return (
    <div className="space-y-2">
      {value.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="space-y-2">
          {value.map((pair, i) => (
            <div key={i} className="flex items-start gap-2">
              <Input
                value={pair.key}
                onChange={(e) => update(i, { ...pair, key: e.target.value })}
                placeholder={keyPlaceholder}
                className="h-8 flex-1"
                disabled={disabled}
              />
              <Input
                value={pair.value}
                onChange={(e) => update(i, { ...pair, value: e.target.value })}
                placeholder={valuePlaceholder}
                className="h-8 flex-1"
                disabled={disabled}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="remove row"
                onClick={() => removeRow(i)}
                disabled={disabled}
              >
                <X />
              </Button>
            </div>
          ))}
        </div>
      )}
      {!disabled && (
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus />
          {addLabel}
        </Button>
      )}
    </div>
  )
}
