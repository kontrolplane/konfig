import type { Orchestration, Schedule } from '@/lib/api/types'

// What a schedule fires when its cron matches: the orchestration by name where
// we know it (falling back to its id), else the function it runs on the agents
// its selector matches.
export function scheduleTarget(schedule: Schedule, orchestrations?: Orchestration[]): string {
  if (schedule.kind === 'orchestration') {
    const id = schedule.target.orchestration_id ?? ''
    return orchestrations?.find((o) => o.id === id)?.name ?? id
  }
  return schedule.target.function ?? ''
}
