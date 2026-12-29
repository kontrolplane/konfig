import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider, type UseMutationResult } from '@tanstack/react-query'
import type { Agent, Task } from '@/lib/api/types'
import { agentKeys } from '@/features/agents/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

import { ProfileDryRunDialog } from './ProfileDryRunDialog'
import { ProfileDryRunResults } from './ProfileDryRunResults'

// The dialog's body was split out so it can be loaded on demand, and that makes
// it a component that renders on its own: the previews come in from the dialog,
// the task reports come out of the query cache. These pin that the split body
// still reads both halves, since the dialog itself is a Radix portal and renders
// nothing but its trigger in a run with no DOM.

const task = (result: string, status: Task['status'] = 'completed'): Task => ({
  id: 'task',
  agent_id: 'agent',
  task_type: 'state',
  payload: {},
  status,
  result,
  created_at: '2026-08-15T10:00:00Z',
})

const CHANGED = `summary: 1 changed, 0 failed, 0 skipped, 0 unchanged
file.motd: would change
@@ -1,1 +1,1 @@
-old
+new`

// Only the four fields the body reads; the rest of a mutation result is noise
// for a static render.
const settled = (overrides: Partial<UseMutationResult<Record<string, string>, Error, void>> = {}) =>
  ({
    isPending: false,
    isError: false,
    error: null,
    mutate: () => {},
    ...overrides,
  }) as unknown as UseMutationResult<Record<string, string>, Error, void>

function render(
  previews: Record<string, string>,
  tasks: Record<string, Task>,
  start = settled(),
  agents?: Agent[],
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const [id, data] of Object.entries(tasks)) client.setQueryData(['tasks', 'detail', id], data)
  if (agents) client.setQueryData(agentKeys.all, agents)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ProfileDryRunResults previews={previews} start={start} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
}

describe('the fleet dry-run results body', () => {
  it('collapses identical reports from the cache into one row with a count', () => {
    const text = render(
      { 'web-01': 't-1', 'web-02': 't-2' },
      { 't-1': task(CHANGED), 't-2': task(CHANGED) },
    )
    expect(text).toContain('2 of 2 agents reported')
    expect(text).toContain('2 agents')
    expect(text).toContain('file.motd')
  })

  // The endpoint answers in agent ids; the hint on the count names the hosts,
  // and falls back to the id only where the fleet has no name for one.
  it('names the agents behind a count by hostname rather than by id', () => {
    const text = render(
      { 'a-1': 't-1', 'a-2': 't-2' },
      { 't-1': task(CHANGED), 't-2': task(CHANGED) },
      settled(),
      [{ id: 'a-1', name: 'web-01.example.net' } as Agent],
    )
    expect(text).toContain('web-01.example.net')
    expect(text).toContain('a-2')
  })

  it('reads as still running while no agent has answered', () => {
    const text = render({ 'web-01': 't-1' }, {})
    expect(text).toContain('running on 1 agent…')
  })

  it('says the run could not be started rather than that nothing matches', () => {
    const text = render({}, {}, settled({ isError: true, error: new Error('forbidden') }))
    expect(text).toContain('the dry run could not be started')
    expect(text).toContain('forbidden')
    expect(text).not.toContain('no online agent matches')
  })
})

describe('the dry-run trigger', () => {
  // The body is lazy; the trigger is not, so the profile page still shows the
  // button on first paint without waiting on the results chunk.
  it('renders the trigger without loading the body', () => {
    const client = new QueryClient()
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ProfileDryRunDialog profileId="p-1" name="web" />
      </QueryClientProvider>,
    )
    expect(markup).toContain('dry run')
    expect(markup).not.toContain('starting…')
  })
})
