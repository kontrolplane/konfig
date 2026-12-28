import { DateTooltip } from '@/components/DateTooltip'
import { cronNeverFires } from '@/features/schedules/cron'
import type { Schedule } from '@/lib/api/types'

// A schedule's next run, as the controlplane computed it.
//
// next_run_at is absent for two different reasons, and they must not read the
// same. The controlplane leaves it out for an expression no calendar satisfies -
// that is "never", and the console's own cronNeverFires agrees. But a
// controlplane older than the field leaves it out for every schedule, and the
// console is built to be run against a controlplane a version apart (see
// settings/version.ts); there "never" on a `0 3 * * *` that fires every night
// would be the console inventing a fault. So "never" only when this side can
// see why, and "unknown" - the console's word for a value it was not told -
// otherwise.
export function NextRun({
  schedule,
  className,
}: {
  schedule: Pick<Schedule, 'cron' | 'next_run_at'>
  className?: string
}) {
  if (schedule.next_run_at) {
    return <DateTooltip date={schedule.next_run_at} future className={className} />
  }
  return <span className={className}>{cronNeverFires(schedule.cron) ? 'never' : 'unknown'}</span>
}
