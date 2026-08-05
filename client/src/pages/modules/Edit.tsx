import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { moduleKeys, moduleQuery } from '@/lib/queries/modules'
import { profilesQuery } from '@/lib/queries/profiles'
import { isManager, type ModuleParameter } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { KeyValueEditor, type Pair } from '@/components/KeyValueEditor'
import { HclHelp } from '@/components/HclHelp'

const EXAMPLE_HCL = `package "\${params.package}" {
  ensure = "present"
}

file "\${params.package}-motd" {
  path    = "/etc/\${params.package}-motd"
  content = "managed by konfig on \${hostname}"
}
`

// Module parameters map to key/value rows: key = name, value = default.
function parametersToEntries(parameters: ModuleParameter[] | undefined): Pair[] {
  return (parameters ?? []).map((parameter) => ({
    key: parameter.name,
    value: parameter.default ?? '',
  }))
}

function entriesToParameters(pairs: Pair[]): ModuleParameter[] {
  return pairs
    .filter((pair) => pair.key.trim() !== '')
    .map((pair) => ({ name: pair.key.trim(), default: pair.value }))
}

export function View() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { account } = useAuth()
  const manager = isManager(account?.role)

  // /modules/new has no param; /modules/$moduleId is the edit form.
  const { moduleId } = useParams({ strict: false })
  const isEdit = Boolean(moduleId)

  const { data: existing, isLoading } = useQuery({
    ...moduleQuery(moduleId ?? ''),
    enabled: isEdit,
  })

  // Reverse edge: profiles that include this module. Filtered client-side from
  // the profile list (includes reference a module by name).
  const { data: profiles } = useQuery({ ...profilesQuery(), enabled: isEdit })
  const includedBy = (profiles ?? []).filter((profile) =>
    (profile.includes ?? []).some((include) => include.module === existing?.name),
  )

  const [name, setName] = useState('')
  const [document, setDocument] = useState(EXAMPLE_HCL)
  const [parameters, setParameters] = useState<Pair[]>([])

  // Prefill the form from the loaded module once it arrives.
  useEffect(() => {
    if (existing) {
      setName(existing.name)
      setDocument(existing.document)
      setParameters(parametersToEntries(existing.parameters))
    }
  }, [existing])

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: name.trim(),
        format: 'hcl' as const,
        document,
        parameters: entriesToParameters(parameters),
      }
      if (isEdit) await api.modules.update(moduleId!, body)
      else await api.modules.create(body)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: moduleKeys.all }),
        isEdit
          ? queryClient.invalidateQueries({ queryKey: moduleKeys.detail(moduleId!) })
          : Promise.resolve(),
      ])
      toast.success(isEdit ? 'module saved' : 'module created')
      navigate({ to: '/modules' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not save module'),
  })

  const del = useMutation({
    mutationFn: () => api.modules.remove(moduleId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: moduleKeys.all })
      toast.success('module deleted')
      navigate({ to: '/modules' })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not delete module'),
  })

  return (
    <div>
      <Link
        to="/modules"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        modules
      </Link>

      {isEdit && isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{isEdit ? 'edit module' : 'create module'}</CardTitle>
            <CardDescription>
              a reusable config document. profiles include it with argument values; the document is
              rendered with the agent's facts and value plus a <code>params.&lt;name&gt;</code> map.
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
              <div className="space-y-1.5">
                <Label htmlFor="module-name">name</Label>
                <Input
                  id="module-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="webserver"
                  disabled={!manager}
                />
              </div>

              <div className="space-y-1.5">
                <Label>parameters</Label>
                <p className="text-[13px] text-muted-foreground">
                  values an include supplies, referenced as <code>params.&lt;name&gt;</code>. the
                  value column is the default used when an include omits the parameter.
                </p>
                <div className="pt-1">
                  <KeyValueEditor
                    value={parameters}
                    onChange={setParameters}
                    disabled={!manager}
                    keyPlaceholder="name (e.g. port)"
                    valuePlaceholder="default (optional)"
                    addLabel="add parameter"
                    emptyText="no parameters, so the module renders with facts and value only."
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="module-document">document</Label>
                <HclHelp params />
                <Textarea
                  id="module-document"
                  value={document}
                  onChange={(e) => setDocument(e.target.value)}
                  spellCheck={false}
                  className="min-h-72 font-mono text-xs"
                  disabled={!manager}
                />
              </div>

              {manager && (
                <div className="flex items-center justify-between">
                  {isEdit ? (
                    <ConfirmDialog
                      title="delete module"
                      description={
                        <>
                          delete the module <strong>{name}</strong>? profiles that include it will
                          fail to render until the include is removed.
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

      {isEdit && !isLoading && (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle className="text-base">included by</CardTitle>
            <CardDescription>
              profiles that include this module. editing the document or parameters affects every
              agent these profiles match.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {includedBy.length === 0 ? (
              <p className="text-sm text-muted-foreground">no profiles include this module yet.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {includedBy.map((profile) => (
                  <Link
                    key={profile.id}
                    to="/profiles/$profileId"
                    params={{ profileId: profile.id }}
                    className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium hover:bg-muted/70"
                  >
                    {profile.name}
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
