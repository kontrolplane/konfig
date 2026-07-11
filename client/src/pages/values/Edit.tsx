import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { valueKeys, valueQuery, valueAgentsQuery } from '@/lib/queries/values'
import { isManager, type Selector } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { SelectorEditor } from '@/components/SelectorEditor'
import {
  KeyValueEditor,
  entriesToRecord,
  recordToEntries,
  type Pair,
} from '@/components/KeyValueEditor'

const EMPTY_SELECTOR: Selector = { requirements: [] }

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  // /values/new has no param; /values/$valueId is the edit form.
  const { valueId } = useParams({ strict: false })
  const isEdit = Boolean(valueId)

  const { data: existing, isLoading } = useQuery({
    ...valueQuery(valueId ?? ''),
    enabled: isEdit,
  })
  const { data: matchingAgents } = useQuery({
    ...valueAgentsQuery(valueId ?? ''),
    enabled: isEdit,
  })

  const [name, setName] = useState('')
  const [priority, setPriority] = useState('0')
  const [selector, setSelector] = useState<Selector>(EMPTY_SELECTOR)
  const [data, setData] = useState<Pair[]>([])

  // Prefill the form from the loaded value once it arrives.
  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setPriority(String(existing.priority))
      setSelector(existing.selector ?? EMPTY_SELECTOR)
      setData(recordToEntries(existing.data))
    }
  }, [existing])

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: name.trim(),
        selector,
        data: entriesToRecord(data),
        priority: Number(priority) || 0,
      }
      if (isEdit) await api.values.update(valueId!, body)
      else await api.values.create(body)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: valueKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: valueKeys.detail(valueId!) })
          : Promise.resolve(),
      ])
      toast.success(isEdit ? 'value saved' : 'value created')
      navigate({ to: '/values' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save value'),
  })

  const del = useMutation({
    mutationFn: () => api.values.remove(valueId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: valueKeys.all })
      toast.success('value deleted')
      navigate({ to: '/values' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete value'),
  })

  return (
    <div>
      <Link
        to="/values"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        values
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{isEdit ? 'edit value' : 'create value'}</CardTitle>
            <CardDescription>
              value data is merged (highest priority wins) and exposed to config documents as{' '}
              <code>value.&lt;key&gt;</code>, e.g. <code>{'${value.db_password}'}</code>.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault()
                if (name.trim()) save.mutate()
              }}
            >
              <div className="flex flex-wrap items-start gap-4">
                <div className="min-w-[200px] flex-1 space-y-1.5">
                  <Label htmlFor="value-name">name</Label>
                  <Input
                    id="value-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="database"
                    disabled={!manager}
                  />
                </div>
                <div className="w-32 space-y-1.5">
                  <Label htmlFor="value-priority">priority</Label>
                  <Input
                    id="value-priority"
                    type="number"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                    disabled={!manager}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>selector</Label>
                <p className="text-[13px] text-muted-foreground">
                  target agents by their facts. <code>matches</code> uses a glob (e.g.{' '}
                  <code>web-*</code>); <code>in</code> takes multiple comma-separated values.
                </p>
                <div className="pt-1">
                  <SelectorEditor value={selector} onChange={setSelector} disabled={!manager} />
                </div>
                {isEdit && (
                  <div className="space-y-1 pt-1">
                    <p className="text-xs text-muted-foreground">
                      applies to {matchingAgents?.length ?? 0}{' '}
                      {(matchingAgents?.length ?? 0) === 1 ? 'agent' : 'agents'}
                    </p>
                    {matchingAgents && matchingAgents.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {matchingAgents.map((agent) => (
                          <Link
                            key={agent.id}
                            to="/agents/$agentId"
                            params={{ agentId: agent.id }}
                            className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium hover:bg-muted/70"
                          >
                            {agent.name}
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>data</Label>
                <p className="text-[13px] text-muted-foreground">
                  key/value pairs exposed to templates as <code>value.&lt;key&gt;</code>.
                </p>
                <div className="pt-1">
                  <KeyValueEditor
                    value={data}
                    onChange={setData}
                    disabled={!manager}
                    keyPlaceholder="key (e.g. db_password)"
                    valuePlaceholder="value"
                    addLabel="add key"
                    emptyText="no data: add a key to expose it to templates."
                  />
                </div>
              </div>

              {manager && (
                <div className="flex items-center justify-between">
                  {isEdit ? (
                    <ConfirmDialog
                      title="delete value"
                      description={
                        <>
                          delete the value <strong>{name}</strong>? templates referencing its keys
                          will no longer resolve them.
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
                  <Button type="submit" size="sm" disabled={save.isPending || name.trim() === ''}>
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
