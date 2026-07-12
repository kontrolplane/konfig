import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Plus, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { orchestrationKeys, orchestrationQuery } from '@/lib/queries/orchestrations'
import { isManager, type Selector, type Step } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { SelectorEditor } from '@/components/SelectorEditor'
import {
  KeyValueEditor,
  entriesToRecord,
  recordToEntries,
  type Pair,
} from '@/components/KeyValueEditor'

const FUNCTIONS = ['ping', 'command', 'package', 'service', 'file', 'converge'] as const

// StepDraft is the editable form of a step (args as ordered pairs).
type StepDraft = {
  name: string
  selector: Selector
  function: string
  args: Pair[]
  batch: string
  require: string[]
  continueOnFailure: boolean
}

const emptyStep = (): StepDraft => ({
  name: '',
  selector: { requirements: [] },
  function: 'command',
  args: [],
  batch: '',
  require: [],
  continueOnFailure: false,
})

function toDraft(step: Step): StepDraft {
  return {
    name: step.name,
    selector: step.selector ?? { requirements: [] },
    function: step.function || 'command',
    args: recordToEntries(step.args as Record<string, string> | undefined),
    batch: step.batch ?? '',
    require: step.require ?? [],
    continueOnFailure: step.continue_on_failure ?? false,
  }
}

function toStep(draft: StepDraft): Step {
  return {
    name: draft.name.trim(),
    selector: draft.selector,
    function: draft.function,
    args: entriesToRecord(draft.args),
    batch: draft.batch.trim() || undefined,
    require: draft.require.length ? draft.require : undefined,
    continue_on_failure: draft.continueOnFailure || undefined,
  }
}

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  const { orchestrationId } = useParams({ strict: false })
  const isEdit = Boolean(orchestrationId)

  const { data: existing, isLoading } = useQuery({
    ...orchestrationQuery(orchestrationId ?? ''),
    enabled: isEdit,
  })

  const [name, setName] = useState('')
  const [steps, setSteps] = useState<StepDraft[]>([emptyStep()])

  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setSteps(existing.steps.length ? existing.steps.map(toDraft) : [emptyStep()])
    }
  }, [existing])

  const updateStep = (index: number, patch: Partial<StepDraft>) =>
    setSteps((current) => current.map((step, i) => (i === index ? { ...step, ...patch } : step)))

  const toggleRequire = (index: number, requisite: string) =>
    setSteps((current) =>
      current.map((step, i) => {
        if (i !== index) return step
        const has = step.require.includes(requisite)
        return {
          ...step,
          require: has ? step.require.filter((r) => r !== requisite) : [...step.require, requisite],
        }
      }),
    )

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), steps: steps.map(toStep) }
      if (isEdit) await api.orchestrations.update(orchestrationId!, body)
      else await api.orchestrations.create(body)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orchestrationKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: orchestrationKeys.detail(orchestrationId!) })
          : Promise.resolve(),
      ])
      toast.success(isEdit ? 'orchestration saved' : 'orchestration created')
      navigate({ to: '/orchestrations' })
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not save orchestration'),
  })

  const del = useMutation({
    mutationFn: () => api.orchestrations.remove(orchestrationId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orchestrationKeys.all })
      toast.success('orchestration deleted')
      navigate({ to: '/orchestrations' })
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not delete orchestration'),
  })

  const invalid =
    name.trim() === '' || steps.some((step) => step.name.trim() === '' || step.function === '')

  return (
    <div>
      <Link
        to="/orchestrations"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        orchestrations
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault()
            if (!invalid) save.mutate()
          }}
        >
          <Card>
            <CardHeader>
              <CardTitle>{isEdit ? 'edit orchestration' : 'create orchestration'}</CardTitle>
              <CardDescription>
                an ordered set of steps. each step runs a function against the agents its selector
                matches; use <code>requires</code> to sequence steps across host groups.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-1.5">
                <Label htmlFor="orchestration-name">name</Label>
                <Input
                  id="orchestration-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="deploy"
                  disabled={!manager}
                />
              </div>
            </CardContent>
          </Card>

          {steps.map((step, index) => (
            <Card key={index}>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">step {index + 1}</CardTitle>
                  {manager && steps.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setSteps((current) => current.filter((_, i) => i !== index))}
                    >
                      <Trash2 />
                      remove
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>name</Label>
                    <Input
                      value={step.name}
                      onChange={(e) => updateStep(index, { name: e.target.value })}
                      placeholder="migrate-db"
                      disabled={!manager}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>function</Label>
                    <Select
                      value={step.function}
                      onValueChange={(v) => updateStep(index, { function: v })}
                      disabled={!manager}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FUNCTIONS.map((f) => (
                          <SelectItem key={f} value={f}>
                            {f}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>selector</Label>
                  <SelectorEditor
                    value={step.selector}
                    onChange={(selector) => updateStep(index, { selector })}
                    disabled={!manager}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>arguments</Label>
                  <KeyValueEditor
                    value={step.args}
                    onChange={(args) => updateStep(index, { args })}
                    disabled={!manager}
                    keyPlaceholder="arg (e.g. command)"
                    valuePlaceholder="value"
                    addLabel="add argument"
                    emptyText="no arguments."
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>batch</Label>
                    <Input
                      value={step.batch}
                      onChange={(e) => updateStep(index, { batch: e.target.value })}
                      placeholder="e.g. 25% or 5, optional"
                      disabled={!manager}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>continue on failure</Label>
                    <div className="flex h-9 items-center">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={step.continueOnFailure}
                        onChange={(e) => updateStep(index, { continueOnFailure: e.target.checked })}
                        disabled={!manager}
                      />
                    </div>
                  </div>
                </div>

                {steps.some((other, i) => i !== index && other.name.trim() !== '') && (
                  <div className="space-y-1.5">
                    <Label>requires</Label>
                    <div className="flex flex-wrap gap-1.5">
                      {steps.map((other, i) =>
                        i === index || other.name.trim() === '' ? null : (
                          <Button
                            key={i}
                            type="button"
                            size="sm"
                            variant={step.require.includes(other.name) ? 'default' : 'outline'}
                            onClick={() => toggleRequire(index, other.name)}
                            disabled={!manager}
                          >
                            {other.name}
                          </Button>
                        ),
                      )}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}

          {manager && (
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSteps((current) => [...current, emptyStep()])}
              >
                <Plus />
                add step
              </Button>

              <div className="flex items-center gap-2">
                {isEdit && (
                  <ConfirmDialog
                    title="delete orchestration"
                    description={
                      <>
                        delete the orchestration <strong>{name}</strong>? existing runs are kept.
                      </>
                    }
                    confirmLabel="delete"
                    onConfirm={() => del.mutateAsync()}
                    trigger={
                      <Button type="button" variant="ghost" size="sm">
                        <Trash2 />
                        delete
                      </Button>
                    }
                  />
                )}
                <Button type="submit" size="sm" disabled={save.isPending || invalid}>
                  {isEdit ? 'save' : 'create'}
                </Button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  )
}
