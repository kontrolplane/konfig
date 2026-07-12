import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { scheduleKeys, scheduleQuery } from '@/lib/queries/schedules'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
import { isManager, type ScheduleKind, type Selector } from '@/lib/api/types'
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

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  const { scheduleId } = useParams({ strict: false })
  const isEdit = Boolean(scheduleId)

  const { data: existing, isLoading } = useQuery({
    ...scheduleQuery(scheduleId ?? ''),
    enabled: isEdit,
  })
  const { data: orchestrations } = useQuery(orchestrationsQuery())

  const [name, setName] = useState('')
  const [cron, setCron] = useState('0 3 * * *')
  const [kind, setKind] = useState<ScheduleKind>('run')
  const [func, setFunc] = useState('converge')
  const [selector, setSelector] = useState<Selector>({ requirements: [] })
  const [args, setArgs] = useState<Pair[]>([])
  const [batch, setBatch] = useState('')
  const [orchestrationId, setOrchestrationId] = useState('')

  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setCron(existing.cron)
      setKind(existing.kind)
      setFunc(existing.target.function || 'converge')
      setSelector(existing.target.selector ?? { requirements: [] })
      setArgs(recordToEntries(existing.target.args as Record<string, string> | undefined))
      setBatch(existing.target.batch ?? '')
      setOrchestrationId(existing.target.orchestration_id ?? '')
    }
  }, [existing])

  const save = useMutation({
    mutationFn: async () => {
      const target =
        kind === 'orchestration'
          ? { orchestration_id: orchestrationId }
          : {
              function: func,
              selector,
              args: entriesToRecord(args),
              batch: batch.trim() || undefined,
            }
      const body = { name: name.trim(), cron: cron.trim(), kind, target }
      if (isEdit) await api.schedules.update(scheduleId!, body)
      else await api.schedules.create(body)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: scheduleKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: scheduleKeys.detail(scheduleId!) })
          : Promise.resolve(),
      ])
      toast.success(isEdit ? 'schedule saved' : 'schedule created')
      navigate({ to: '/schedules' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save schedule'),
  })

  const del = useMutation({
    mutationFn: () => api.schedules.remove(scheduleId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: scheduleKeys.all })
      toast.success('schedule deleted')
      navigate({ to: '/schedules' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete schedule'),
  })

  const invalid =
    name.trim() === '' ||
    cron.trim() === '' ||
    (kind === 'orchestration' && orchestrationId === '') ||
    (kind === 'run' && func === '')

  return (
    <div>
      <Link
        to="/schedules"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        schedules
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{isEdit ? 'edit schedule' : 'create schedule'}</CardTitle>
            <CardDescription>
              fire a run or an orchestration on a cron schedule (evaluated in the controlplane's
              local time).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault()
                if (!invalid) save.mutate()
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="schedule-name">name</Label>
                <Input
                  id="schedule-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="nightly-converge"
                  disabled={!manager}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="schedule-cron">cron</Label>
                <Input
                  id="schedule-cron"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  placeholder="0 3 * * *"
                  className="font-mono"
                  disabled={!manager}
                />
                <p className="text-[13px] text-muted-foreground">
                  minute hour day-of-month month day-of-week
                </p>
              </div>

              <div className="space-y-1.5">
                <Label>kind</Label>
                <Select
                  value={kind}
                  onValueChange={(v) => setKind(v as ScheduleKind)}
                  disabled={!manager}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="run">run — a fleet function</SelectItem>
                    <SelectItem value="orchestration">orchestration — run a workflow</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {kind === 'orchestration' ? (
                <div className="space-y-1.5">
                  <Label>orchestration</Label>
                  <Select
                    value={orchestrationId}
                    onValueChange={setOrchestrationId}
                    disabled={!manager}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="select an orchestration" />
                    </SelectTrigger>
                    <SelectContent>
                      {(orchestrations ?? []).map((orchestration) => (
                        <SelectItem key={orchestration.id} value={orchestration.id}>
                          {orchestration.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label>function</Label>
                    <Select value={func} onValueChange={setFunc} disabled={!manager}>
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
                  <div className="space-y-1.5">
                    <Label>selector</Label>
                    <SelectorEditor value={selector} onChange={setSelector} disabled={!manager} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>arguments</Label>
                    <KeyValueEditor
                      value={args}
                      onChange={setArgs}
                      disabled={!manager}
                      keyPlaceholder="arg (e.g. command)"
                      valuePlaceholder="value"
                      addLabel="add argument"
                      emptyText="no arguments."
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="schedule-batch">batch</Label>
                    <Input
                      id="schedule-batch"
                      value={batch}
                      onChange={(e) => setBatch(e.target.value)}
                      placeholder="e.g. 25% or 5, optional"
                      disabled={!manager}
                    />
                  </div>
                </>
              )}

              {manager && (
                <div className="flex items-center justify-between">
                  {isEdit ? (
                    <ConfirmDialog
                      title="delete schedule"
                      description={
                        <>
                          delete the schedule <strong>{name}</strong>? it will stop firing
                          immediately.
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
                  ) : (
                    <span />
                  )}
                  <Button type="submit" size="sm" disabled={save.isPending || invalid}>
                    {isEdit ? 'save' : 'create'}
                  </Button>
                </div>
              )}
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
