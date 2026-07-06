import { Boxes, FileText, Layers } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentDryRunDialog } from '@/components/AgentDryRunDialog'
import { useAgentId, useAgentState } from '../agent'

export function View() {
  const agentId = useAgentId()
  const { data: state, isLoading } = useAgentState()

  const header = (
    <div className="mb-4 flex items-center justify-between">
      <h2 className="text-sm font-medium text-muted-foreground">desired state</h2>
      <AgentDryRunDialog agentId={agentId} />
    </div>
  )

  if (isLoading && !state) {
    return (
      <div>
        {header}
        <div className="space-y-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  const isEmpty =
    !state || (state.files.length === 0 && state.packages.length === 0 && state.services.length === 0)

  if (isEmpty) {
    return (
      <div>
        {header}
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
            <div className="rounded-full bg-muted p-3 text-muted-foreground">
              <FileText className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">no desired state applied yet</p>
              <p className="text-sm text-muted-foreground">
                apply a config from the apply tab and its resources will show up here.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div>
      {header}
      <div className="space-y-6">
      {state.files.length > 0 && (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <FileText className="size-4" /> files
          </h2>
          {state.files.map((f) => (
            <Card key={f.name} className="gap-0 overflow-hidden p-0">
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <span className="text-sm font-medium">{f.name}</span>
                <code className="text-xs text-muted-foreground">{f.path}</code>
                <div className="ml-auto flex items-center gap-2">
                  {(f.owner || f.group) && (
                    <Badge variant="secondary" className="font-mono">
                      {[f.owner, f.group].filter(Boolean).join(':')}
                    </Badge>
                  )}
                  {f.mode && (
                    <Badge variant="secondary" className="font-mono">
                      {f.mode}
                    </Badge>
                  )}
                </div>
              </div>
              <pre className="overflow-x-auto border-t border-border bg-muted/30 px-4 py-3 font-mono text-xs">
                {f.content}
              </pre>
            </Card>
          ))}
        </section>
      )}

      {state.packages.length > 0 && (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Boxes className="size-4" /> packages
          </h2>
          <Card className="gap-0 divide-y divide-border p-0">
            {state.packages.map((p) => (
              <div key={p.name} className="flex items-center gap-2 px-4 py-3">
                <span className="font-mono text-sm">{p.name}</span>
                <Badge variant="secondary" className="ml-auto">
                  {p.ensure}
                </Badge>
              </div>
            ))}
          </Card>
        </section>
      )}

      {state.services.length > 0 && (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Layers className="size-4" /> services
          </h2>
          <Card className="gap-0 divide-y divide-border p-0">
            {state.services.map((s) => (
              <div key={s.name} className="flex items-center gap-2 px-4 py-3">
                <span className="font-mono text-sm">{s.name}</span>
                <Badge variant="secondary" className="ml-auto">
                  {s.ensure}
                </Badge>
              </div>
            ))}
          </Card>
        </section>
      )}
      </div>
    </div>
  )
}
