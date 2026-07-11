import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { reactorKeys, reactorQuery } from '@/lib/queries/reactors'
import { isManager, type ReactorAction } from '@/lib/api/types'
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
import { KeyValueEditor, type Pair } from '@/components/KeyValueEditor'

const FUNCTIONS = ['ping', 'command', 'package', 'service', 'file'] as const

function argsToEntries(args: Record<string, unknown> | undefined): Pair[] {
  return Object.entries(args ?? {}).map(([key, value]) => ({ key, value: String(value ?? '') }))
}

function entriesToArgs(pairs: Pair[]): Record<string, string> {
  const args: Record<string, string> = {}
  for (const pair of pairs) {
    if (pair.key.trim() !== '') args[pair.key.trim()] = pair.value
  }
  return args
}

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  const { reactorId } = useParams({ strict: false })
  const isEdit = Boolean(reactorId)

  const { data: existing, isLoading } = useQuery({
    ...reactorQuery(reactorId ?? ''),
    enabled: isEdit,
  })

  const [name, setName] = useState('')
  const [category, setCategory] = useState('')
  const [event, setEvent] = useState('')
  const [action, setAction] = useState<ReactorAction>('converge')
  const [func, setFunc] = useState<string>('ping')
  const [args, setArgs] = useState<Pair[]>([])
  const [webhookURL, setWebhookURL] = useState('')

  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setCategory(existing.category)
      setEvent(existing.event)
      setAction(existing.action)
      setFunc(existing.function || 'ping')
      setArgs(argsToEntries(existing.args))
      setWebhookURL(existing.webhook_url ?? '')
    }
  }, [existing])

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: name.trim(),
        category: category.trim(),
        event: event.trim(),
        action,
        function: action === 'run' ? func : '',
        args: action === 'run' ? entriesToArgs(args) : {},
        webhook_url: action === 'webhook' ? webhookURL.trim() : '',
      }
      if (isEdit) await api.reactors.update(reactorId!, body)
      else await api.reactors.create(body)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: reactorKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: reactorKeys.detail(reactorId!) })
          : Promise.resolve(),
      ])
      toast.success(isEdit ? 'reactor saved' : 'reactor created')
      navigate({ to: '/reactors' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save reactor'),
  })

  const del = useMutation({
    mutationFn: () => api.reactors.remove(reactorId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: reactorKeys.all })
      toast.success('reactor deleted')
      navigate({ to: '/reactors' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete reactor'),
  })

  const invalid =
    name.trim() === '' ||
    (action === 'webhook' && webhookURL.trim() === '') ||
    (action === 'run' && func === '')

  return (
    <div>
      <Link
        to="/reactors"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        reactors
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{isEdit ? 'edit reactor' : 'create reactor'}</CardTitle>
            <CardDescription>
              react to a fleet event. leave a match field empty to match any value. the action runs
              against the agent the event names.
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
                <Label htmlFor="reactor-name">name</Label>
                <Input
                  id="reactor-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="traefik-heal"
                  disabled={!manager}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="reactor-category">category</Label>
                  <Input
                    id="reactor-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="any (e.g. beacon)"
                    disabled={!manager}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reactor-event">event</Label>
                  <Input
                    id="reactor-event"
                    value={event}
                    onChange={(e) => setEvent(e.target.value)}
                    placeholder="any (e.g. service_down)"
                    disabled={!manager}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>action</Label>
                <Select
                  value={action}
                  onValueChange={(v) => setAction(v as ReactorAction)}
                  disabled={!manager}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="converge">
                      converge — re-apply the agent's desired state
                    </SelectItem>
                    <SelectItem value="run">run — run a function on the agent</SelectItem>
                    <SelectItem value="webhook">webhook — POST the event to a URL</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {action === 'run' && (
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
                    <Label>arguments</Label>
                    <p className="text-[13px] text-muted-foreground">
                      function arguments, e.g. <code>command</code> for command, <code>name</code>{' '}
                      and <code>ensure</code> for package/service.
                    </p>
                    <div className="pt-1">
                      <KeyValueEditor
                        value={args}
                        onChange={setArgs}
                        disabled={!manager}
                        keyPlaceholder="arg (e.g. name)"
                        valuePlaceholder="value"
                        addLabel="add argument"
                        emptyText="no arguments."
                      />
                    </div>
                  </div>
                </>
              )}

              {action === 'webhook' && (
                <div className="space-y-1.5">
                  <Label htmlFor="reactor-webhook">webhook URL</Label>
                  <Input
                    id="reactor-webhook"
                    value={webhookURL}
                    onChange={(e) => setWebhookURL(e.target.value)}
                    placeholder="https://example.com/hook"
                    disabled={!manager}
                  />
                </div>
              )}

              {manager && (
                <div className="flex items-center justify-between">
                  {isEdit ? (
                    <ConfirmDialog
                      title="delete reactor"
                      description={
                        <>
                          delete the reactor <strong>{name}</strong>? it will stop reacting to
                          events immediately.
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
