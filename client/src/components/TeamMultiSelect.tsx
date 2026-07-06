import { Check } from 'lucide-react'
import type { Team } from '@/lib/api/types'
import { cn } from '@/lib/utils'

// Toggle-chip multi-select. An agent is shared with a set of teams, so the
// control favours seeing every option at once over a collapsed dropdown.
export function TeamMultiSelect({
  teams,
  value,
  onChange,
  disabled,
}: {
  teams: Team[]
  value: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
}) {
  function toggle(id: string) {
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id])
  }

  if (teams.length === 0) {
    return <p className="text-sm text-muted-foreground">no teams available.</p>
  }

  return (
    <div className="flex flex-wrap gap-2">
      {teams.map((t) => {
        const selected = value.includes(t.id)
        return (
          <button
            key={t.id}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => toggle(t.id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              selected
                ? 'border-foreground bg-foreground text-background'
                : 'border-input text-muted-foreground hover:text-foreground',
            )}
          >
            {selected && <Check className="size-3.5" />}
            {t.name}
          </button>
        )
      })}
    </div>
  )
}
