import { useEffect, useState } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, ExternalLink, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { profileKeys, profileQuery, profileAgentsQuery } from '@/lib/queries/profiles'
import { modulesQuery } from '@/lib/queries/modules'
import { isManager, type Include, type Selector } from '@/lib/api/types'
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
import { Textarea } from '@/components/ui/textarea'
import { Link } from '@tanstack/react-router'
import { Plus, X } from 'lucide-react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { SelectorEditor } from '@/components/SelectorEditor'
import { HclHelp } from '@/components/HclHelp'
import {
  KeyValueEditor,
  entriesToRecord,
  recordToEntries,
  type Pair,
} from '@/components/KeyValueEditor'

// A profile include in the form: a module name plus its argument pairs.
type IncludeDraft = { module: string; args: Pair[] }

const EXAMPLE_HCL = `package "curl" {
  ensure = "present"
}

file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig"
  mode    = "0644"
}
`

const EMPTY_SELECTOR: Selector = { requirements: [] }

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  // /profiles/new has no param; /profiles/$profileId is the edit form.
  const { profileId } = useParams({ strict: false })
  const isEdit = Boolean(profileId)

  const { data: existing, isLoading } = useQuery({
    ...profileQuery(profileId ?? ''),
    enabled: isEdit,
  })
  const { data: matchingAgents } = useQuery({
    ...profileAgentsQuery(profileId ?? ''),
    enabled: isEdit,
  })
  const { data: modules } = useQuery(modulesQuery())

  // Resolve an included module (referenced by name) to its id so it can link to
  // the module editor.
  const moduleIdByName = new Map((modules ?? []).map((m) => [m.name, m.id]))

  const [name, setName] = useState('')
  const [priority, setPriority] = useState('0')
  const [selector, setSelector] = useState<Selector>(EMPTY_SELECTOR)
  const [document, setDocument] = useState(EXAMPLE_HCL)
  const [includes, setIncludes] = useState<IncludeDraft[]>([])

  // Prefill the form from the loaded profile once it arrives.
  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setPriority(String(existing.priority))
      setSelector(existing.selector ?? EMPTY_SELECTOR)
      setDocument(existing.document)
      setIncludes(
        (existing.includes ?? []).map((include) => ({
          module: include.module,
          args: recordToEntries(include.args),
        })),
      )
    }
  }, [existing])

  const save = useMutation({
    mutationFn: async () => {
      const resolvedIncludes: Include[] = includes
        .filter((include) => include.module !== '')
        .map((include) => ({ module: include.module, args: entriesToRecord(include.args) }))
      const body = {
        name: name.trim(),
        selector,
        format: 'hcl' as const,
        document,
        priority: Number(priority) || 0,
        includes: resolvedIncludes,
      }
      const id = isEdit ? profileId! : (await api.profiles.create(body)).id
      if (isEdit) await api.profiles.update(id, body)
      const { converged } = await api.profiles.converge(id)
      return converged
    },
    onSuccess: async (converged) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: profileKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: profileKeys.detail(profileId!) })
          : Promise.resolve(),
        queryClient.invalidateQueries({ queryKey: ['agents'] }),
      ])
      toast.success(`converging ${converged} ${converged === 1 ? 'agent' : 'agents'}`)
      navigate({ to: '/profiles' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save profile'),
  })

  const del = useMutation({
    mutationFn: () => api.profiles.remove(profileId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.all })
      toast.success('profile deleted')
      navigate({ to: '/profiles' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete profile'),
  })

  return (
    <div>
      <Link
        to="/profiles"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        profiles
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{isEdit ? 'edit profile' : 'create profile'}</CardTitle>
            <CardDescription>
              a profile applies its config to every agent its selector matches. an empty selector
              targets all agents; higher priority wins a conflict, and an agent's manual apply
              overrides profiles.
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
                  <Label htmlFor="profile-name">name</Label>
                  <Input
                    id="profile-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="baseline"
                    disabled={!manager}
                  />
                </div>
                <div className="w-32 space-y-1.5">
                  <Label htmlFor="profile-priority">priority</Label>
                  <Input
                    id="profile-priority"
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
                      matches {matchingAgents?.length ?? 0}{' '}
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
                <Label htmlFor="profile-document">document</Label>
                <HclHelp params />
                <Textarea
                  id="profile-document"
                  value={document}
                  onChange={(e) => setDocument(e.target.value)}
                  spellCheck={false}
                  className="min-h-72 font-mono text-xs"
                  disabled={!manager}
                />
              </div>

              <div className="space-y-1.5">
                <Label>includes</Label>
                <p className="text-[13px] text-muted-foreground">
                  reuse modules, expanded before this profile's own document. arguments are exposed
                  to the module as <code>params.&lt;key&gt;</code>.
                </p>
                <div className="space-y-3 pt-1">
                  {includes.length === 0 && (
                    <p className="text-sm text-muted-foreground">no modules included.</p>
                  )}
                  {includes.map((include, index) => (
                    <div key={index} className="rounded-lg border border-border p-3">
                      <div className="flex items-center gap-2">
                        <Select
                          value={include.module}
                          onValueChange={(v) =>
                            setIncludes((current) =>
                              current.map((entry, i) =>
                                i === index ? { ...entry, module: v } : entry,
                              ),
                            )
                          }
                          disabled={!manager}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="select a module" />
                          </SelectTrigger>
                          <SelectContent>
                            {(modules ?? []).map((module) => (
                              <SelectItem key={module.id} value={module.name}>
                                {module.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {moduleIdByName.get(include.module) && (
                          <Button asChild variant="ghost" size="icon-sm" title="open module">
                            <Link
                              to="/modules/$moduleId"
                              params={{ moduleId: moduleIdByName.get(include.module)! }}
                            >
                              <ExternalLink />
                            </Link>
                          </Button>
                        )}
                        {manager && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() =>
                              setIncludes((current) => current.filter((_, i) => i !== index))
                            }
                          >
                            <X />
                          </Button>
                        )}
                      </div>
                      <div className="pt-2">
                        <KeyValueEditor
                          value={include.args}
                          onChange={(args) =>
                            setIncludes((current) =>
                              current.map((entry, i) => (i === index ? { ...entry, args } : entry)),
                            )
                          }
                          disabled={!manager}
                          keyPlaceholder="arg (e.g. port)"
                          valuePlaceholder="value"
                          addLabel="add argument"
                          emptyText="no arguments, so the module's defaults are used."
                        />
                      </div>
                    </div>
                  ))}
                  {manager && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setIncludes((current) => [...current, { module: '', args: [] }])
                      }
                    >
                      <Plus />
                      include module
                    </Button>
                  )}
                </div>
              </div>

              {manager && (
                <div className="flex items-center justify-between">
                  {isEdit ? (
                    <ConfirmDialog
                      title="delete profile"
                      description={
                        <>
                          delete the profile <strong>{name}</strong>? agents keep their current
                          state until they are applied again.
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
                  <Button
                    type="submit"
                    size="sm"
                    disabled={save.isPending || name.trim() === '' || document.trim() === ''}
                  >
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
