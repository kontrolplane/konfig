import type { Reactor } from '@/lib/api/types'

// The event pattern a reactor matches, as category.event; an empty field is a
// wildcard.
export function reactorPattern(reactor: Reactor): string {
  return `${reactor.category || '*'}.${reactor.event || '*'}`
}

// The event categories the controlplane emits about itself rather than about an
// agent (a sync, a schedule firing, an orchestration progressing). They carry no
// agent id, so a converge or run reactor watching one has nothing to act on.
// Worth saying on the page, because the reactor is otherwise perfectly valid and
// simply never does anything.
const orgScopedCategories = ['config', 'schedule', 'orchestration']

export function actsOnNoAgent(reactor: Reactor): boolean {
  return reactor.action !== 'webhook' && orgScopedCategories.includes(reactor.category)
}

// What the reactor fires at: the function it runs or the url it posts to. A
// converge reactor has no target of its own (it converges the matching agents),
// so this is empty and the caller words that case.
export function reactorTarget(reactor: Reactor): string {
  if (reactor.action === 'run') return reactor.function ?? ''
  if (reactor.action === 'webhook') return reactor.webhook_url ?? ''
  return ''
}
