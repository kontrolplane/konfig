import { useQuery } from '@tanstack/react-query'
import { CalendarClock, History } from 'lucide-react'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { ListBody, RowName } from '@/components/List'
import { RunStatusBadge } from '@/components/StatusBadge'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SectionCard } from './SectionCard'

// The pair of automation panels: what has run, and what is going to.
//
// Both read a query of their own, so both own their own five states, and
// neither can blank the other: a controlplane that answers about schedules and
// not about runs is the normal case here, not the exception.

// How much of each list the dashboard previews. Also the number of placeholder
// rows, so the panel is the same height while it loads as it is once it has
// loaded.
const PREVIEW = 5

// run, started, status / schedule, cron, last run.
const COLUMNS = 3

// Recent orchestration runs: the five newest, with their outcome.
export function RecentRuns() {
  const runs = useQuery(orchestrationRunsQuery())
  const recent = (runs.data ?? []).slice(0, PREVIEW)

  return (
    <SectionCard title="orchestration runs" to="/orchestration-runs">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>run</TableHead>
            <TableHead>started</TableHead>
            <TableHead className="text-right">status</TableHead>
          </TableRow>
        </TableHeader>
        {/* The whole branch, including the one this panel used to get wrong:
            there was no pending state at all, so the first seconds of every
            visit - and every second of a slow controlplane - rendered "no runs
            yet." A fleet that has never run an orchestration and a fleet whose
            runs have not arrived yet are not the same fact, and the first one
            sends an operator to their konfig.hcl. */}
        <ListBody
          state={runs}
          rows={recent.length}
          colSpan={COLUMNS}
          subject="runs"
          skeletonRows={PREVIEW}
          empty={{
            icon: History,
            title: 'no runs yet',
            hint: 'runs appear here once an orchestration fires, from the konfig cli or a schedule.',
          }}
        >
          {recent.map((run) => (
            <TableRow key={run.id}>
              {/* These two panels are a table in a ~470px grid column, which is
                  where a run name declared as a path through the config repo
                  (`platform/observability/node-exporter-upgrade`) stops fitting:
                  TableCell is whitespace-nowrap by default, so the name sized
                  the column at max-content, the table ran wider than the card,
                  and Card's overflow-hidden cut the status badge in half - the
                  one column this panel exists for. Seen in the desktop render,
                  not deduced: the header read "statu".

                  break-words, not break-all (§4): a run name breaks at its own
                  hyphens first, and min-content stays the longest unbroken
                  segment, so the column still claims real width and cannot
                  collapse to a character the way it would under break-all in an
                  auto-layout table.

                  `w-full max-w-0` on top of that, which is what finally made it
                  fit. break-words leaves min-content at the longest *word*, and
                  WebKit does not break after a slash: the render showed
                  `platform/observability/node-` as one 28-character word, so the
                  column still demanded ~230px and the badge was still cut. This
                  is the RowFill geometry without the truncate - the column
                  contributes nothing to the table's minimum and absorbs whatever
                  the two fixed columns leave, and the name wraps inside it.

                  The min-w floor is not decoration: with the cell free to
                  shrink to its own min-content, a 250px panel rendered
                  `nightly-security-patch-rollout-eu-central-1` as a ribbon of
                  four-character fragments - one `break-words` break per line.
                  The floor trades that for the table overrunning a panel
                  narrower than the two-up grid is ever drawn at. */}
              <RowName
                className="min-w-28 w-full max-w-0 whitespace-normal break-words"
                to="/orchestration-runs/$runId"
                params={{ runId: run.id }}
              >
                {run.name}
              </RowName>
              <TableCell className="text-muted-foreground">
                <DateTooltip date={run.created_at} />
              </TableCell>
              {/* The shared badge, not a local mapping. This panel had its own
                  default/secondary/destructive one, so a succeeded run read as
                  a solid primary pill on the dashboard and a green success
                  badge two clicks away - the one place an operator compares
                  fleet state at a glance was the one place the colour language
                  differed. RunStatusBadge is keyed by the generated status
                  union, so a status added upstream fails the build rather than
                  rendering as a pill that means nothing. */}
              <TableCell className="text-right">
                <RunStatusBadge status={run.status} />
              </TableCell>
            </TableRow>
          ))}
        </ListBody>
      </Table>
    </SectionCard>
  )
}

// Schedules: cron-triggered runs and orchestrations, with their last fire time.
export function Schedules() {
  const schedules = useQuery(schedulesQuery())
  const recent = (schedules.data ?? []).slice(0, PREVIEW)

  return (
    <SectionCard title="schedules" to="/automation/schedules">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>schedule</TableHead>
            <TableHead>cron</TableHead>
            <TableHead className="text-right">last run</TableHead>
          </TableRow>
        </TableHeader>
        {/* Same trap as the runs panel, and the same wording as the schedules
            page itself: "no schedules yet" is a claim about the config repo,
            and neither a dead controlplane nor a request still in flight is
            allowed to make it. */}
        <ListBody
          state={schedules}
          rows={recent.length}
          colSpan={COLUMNS}
          subject="schedules"
          skeletonRows={PREVIEW}
          empty={{
            icon: CalendarClock,
            title: 'no schedules yet',
            hint: "a schedule fires a function or an orchestration on a cron. declare one as a schedule block in your config repo's konfig.hcl; the controlplane syncs it here.",
          }}
        >
          {recent.map((schedule) => (
            <TableRow key={schedule.id}>
              {/* No RowName, unlike the runs panel: this preview does not link
                  a schedule to its own page, so the cell is text rather than a
                  link that goes nowhere. */}
              {/* Wraps, and fills, for the same reasons as the runs panel's
                  name - and it was worse here: with the name at max-content,
                  "last run" was clipped to "6" and the cron column to a stub. */}
              <TableCell className="min-w-28 w-full max-w-0 whitespace-normal break-words font-medium">
                {schedule.name}
              </TableCell>
              <TableCell>
                <code className="text-ui text-muted-foreground">{schedule.cron}</code>
              </TableCell>
              <TableCell className="text-right text-muted-foreground">
                {/* A cron that has never fired is the interesting case, so it is
                    spelled out rather than shown as an empty cell. */}
                {schedule.last_run_at ? <DateTooltip date={schedule.last_run_at} /> : 'never'}
              </TableCell>
            </TableRow>
          ))}
        </ListBody>
      </Table>
    </SectionCard>
  )
}
