import { Plus, X } from 'lucide-react'
import type { Requirement, Selector, SelectorOperator } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const OPERATORS: SelectorOperator[] = ['equals', 'not_equals', 'matches', 'in', 'exists']

// Human-readable operator labels; the wire value stays the snake_case enum.
const OPERATOR_LABELS: Record<SelectorOperator, string> = {
  equals: 'equals',
  not_equals: 'not equals',
  matches: 'matches glob',
  in: 'is one of',
  exists: 'exists',
}

// A controlled editor for a Selector. Each row is one requirement: a fact, an
// operator, and (for value operators) a value input. `in` takes comma-separated
// values stored as `values: string[]`; `exists` hides the value input entirely.
export function SelectorEditor({
  value,
  onChange,
  disabled,
}: {
  value: Selector
  onChange: (s: Selector) => void
  disabled?: boolean
}) {
  const requirements = value.requirements

  const update = (index: number, next: Requirement) =>
    onChange({ requirements: requirements.map((r, i) => (i === index ? next : r)) })

  const add = () =>
    onChange({
      requirements: [...requirements, { fact: '', operator: 'equals', value: '' }],
    })

  const removeRow = (index: number) =>
    onChange({ requirements: requirements.filter((_, i) => i !== index) })

  const setOperator = (index: number, operator: SelectorOperator) => {
    const prev = requirements[index]
    const next: Requirement = { fact: prev.fact, operator }
    if (operator === 'in') {
      next.values = prev.values ?? (prev.value ? [prev.value] : [])
    } else if (operator !== 'exists') {
      next.value = prev.value ?? (prev.values ? prev.values.join(', ') : '')
    }
    update(index, next)
  }

  return (
    <div className="space-y-2">
      {requirements.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">no requirements: targets all agents.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="flex-1">fact</span>
            <span className="w-36">operator</span>
            <span className="flex-1">value</span>
            <span className="w-8" />
          </div>
          {requirements.map((req, i) => (
            <div key={i} className="flex items-start gap-2">
              <Input
                value={req.fact}
                onChange={(e) => update(i, { ...req, fact: e.target.value })}
                placeholder="fact (e.g. os)"
                className="h-8 flex-1"
                disabled={disabled}
              />
              <Select
                value={req.operator}
                onValueChange={(v) => setOperator(i, v as SelectorOperator)}
                disabled={disabled}
              >
                <SelectTrigger className="h-8 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OPERATORS.map((op) => (
                    <SelectItem key={op} value={op}>
                      {OPERATOR_LABELS[op]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {req.operator === 'exists' ? (
                <div className="flex h-8 flex-1 items-center text-xs text-muted-foreground">
                  no value needed
                </div>
              ) : req.operator === 'in' ? (
                <Input
                  value={(req.values ?? []).join(', ')}
                  onChange={(e) =>
                    update(i, {
                      ...req,
                      values: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="values (comma-separated)"
                  className="h-8 flex-1"
                  disabled={disabled}
                />
              ) : (
                <Input
                  value={req.value ?? ''}
                  onChange={(e) => update(i, { ...req, value: e.target.value })}
                  placeholder={req.operator === 'matches' ? 'glob (e.g. web-*)' : 'value'}
                  className="h-8 flex-1"
                  disabled={disabled}
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="remove requirement"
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
          add requirement
        </Button>
      )}
    </div>
  )
}
