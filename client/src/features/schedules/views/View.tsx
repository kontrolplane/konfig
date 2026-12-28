import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock } from 'lucide-react'
import type { Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import {
  orchestrationNames,
  scheduleKind,
  scheduleTarget,
  UNKNOWN_KIND_NOTE,
} from '@/features/schedules/schedule'
import { cronNeverFires, cronPhrase, ZONE_NOTE } from '@/features/schedules/cron'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { subtextClass } from '@/components/typography'
import {
  ListBody,
  ListCard,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 6

// A schedule that can never fire is marked in the list as well as on its detail
// page, for the same reason the reactor list marks a dead pattern: the list is
// where an operator scans for the one rule that is not doing its job, and an
// expression like `0 0 30 2 *` is invisible everywhere else. It parses, it
// syncs, the controlplane sweeps past it every thirty seconds, and nothing
// reports that it has never matched.
function NeverMark({ cron }: { cron: string }) {
  const reason = cronNeverFires(cron)
  if (!reason) return null

  // HintTooltip rather than a native `title`: `title` is keyboard-unreachable,
  // arrives after a browser-owned delay, cannot be styled, and ignores the
  // console's disable-tooltips preference. Its sr-only copy of the hint is also
  // why this warning is never colour alone.
  return (
    <HintTooltip
      hint={`never fires: ${reason}`}
      underline={false}
      className="inline-flex shrink-0 items-center text-warning"
    >
      <AlertTriangle aria-hidden className="size-3.5" />
    </HintTooltip>
  )
}

// When it fires, in words, with the expression underneath: the sentence is what
// an operator scans a timetable for, and the cron is what they compare against
// the manifest. An expression too unusual to phrase keeps the expression alone.
//
// The expression is `whitespace-nowrap` and the cell around it (see the row) is
// `whitespace-normal`, which is the pairing this cell needs and did not have.
// `break-all` was on both codes here, and in a `whitespace-nowrap` TableCell it
// did nothing at all - nowrap suppresses every soft wrap opportunity, so
// word-break never applies. What it left behind was a cell three pieces of text
// wide on one line (the sentence, the zone qualifier, the expression), and in
// the desktop render that plus a 62-character name took the whole table: the
// `fires` column - the RowFill, the most descriptive one - was squeezed to about
// 100px, its kind badge was cut mid-word to "functio" and "orchest", and the
// function name beside it rendered at no width at all. Letting the sentence wrap
// and keeping only the expression on one line gives the column a min-content of
// one cron (~180px) instead of one full line of prose.
//
// nowrap on the expression rather than `break-words`, even though a cron has
// spaces to break at: it is the string an operator diffs against konfig.hcl
// field by field, and `0 0,6,12,18 1,15` over one line and `1,4,7,10 *` over
// the next reads as a different expression than it is.
function When({ cron }: { cron: string }) {
  const phrase = cronPhrase(cron)

  if (!phrase)
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <code data-verbatim className="min-w-0 whitespace-nowrap text-ui">
          {cron}
        </code>
        <NeverMark cron={cron} />
      </span>
    )

  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 text-sm">
          {phrase.text}
          {/* Whose clock. pkg/cron matches the expression against the
              controlplane host's local time and that zone is not on the wire,
              so "at 02:00" with nothing after it is read as the operator's own
              02:00 - and the two are routinely hours apart. Only the phrasings
              that name an hour or a day carry it; "every 15 minutes" is the
              same quarter hour everywhere and a qualifier there would just
              train the eye to skip the ones that matter. */}
          {phrase.anchored && <span className={subtextClass}> {ZONE_NOTE}</span>}
        </span>
        <NeverMark cron={cron} />
      </span>
      {/* data-verbatim is belt-and-braces on a <code> (index.css already exempts
          code from the lowercase rule), and it is here because a cron
          expression is data an operator diffs against konfig.hcl character by
          character - it must not be restyled by anything this cell is ever
          moved inside. */}
      <code data-verbatim className="min-w-0 whitespace-nowrap text-2xs text-muted-foreground">
        {cron}
      </code>
    </span>
  )
}

// What fires: an orchestration by name, or a function fanned out to the agents
// the schedule's selector matches. The kind badge labels which of the two it is,
// so the old standalone "kind" column no longer has to be read together with a
// target it did not explain.
//
// The third case is a kind the console does not know. It used to fall into the
// function branch and be labelled "function", which is the console asserting
// something about an automation that - per the controlplane's own switch - fires
// nothing at all. The raw value goes out verbatim instead, with the reason on
// the hint.
function Fires({ schedule, target }: { schedule: Schedule; target: string }) {
  const kind = scheduleKind(schedule)

  return (
    <span className="flex min-w-0 items-center gap-2">
      {kind === null ? (
        <HintTooltip hint={UNKNOWN_KIND_NOTE} underline={false} passthrough className="min-w-0">
          {/* data-verbatim because this is the controlplane's own string and
              [data-slot='badge'] is one of index.css's lowercasing selectors: a
              kind sent as `Canary` reaching the operator as `canary` is the
              console misquoting the one value on the row it cannot interpret.

              shape="block" and no shrink-0, unlike the two badges below: those
              carry a word this console chose and can never outgrow a pill,
              while this one carries an unbounded string from a controlplane
              that is by definition newer than the console. As a nowrap,
              overflow-hidden pill it was cut mid-word in the render ("CanaryP"),
              which is the one value on the row an operator has to read
              character-perfect to know what they are looking at.

              wrap-anywhere on top of shape="block", because block alone was
              still not enough here: the badge's text is an anonymous flex item,
              whose automatic minimum size is its min-content, and `break-words`
              leaves min-content at the whole word for a camel-cased token with
              no break opportunity in it. So the badge could not shrink and
              `max-w-full` never bound - a 39-character kind overran the card in
              the render. `overflow-wrap: anywhere` is the one value that does
              lower min-content, and it is right for this and wrong for the cron
              beside it: this is an opaque token, and a cron is a structure with
              its own break points. */}
          <Badge data-verbatim shape="block" variant="warning" className="wrap-anywhere">
            {schedule.kind || 'no kind'}
          </Badge>
        </HintTooltip>
      ) : (
        <Badge variant="secondary" className="shrink-0">
          {kind === 'orchestration' ? 'orchestration' : 'function'}
        </Badge>
      )}
      {/* The reveal is a HintTooltip rather than a native `title`: `title` is
          keyboard-unreachable, arrives after a browser-owned delay, and bypasses
          the console's disable-tooltips preference. `passthrough` because this
          wraps the row's widest cell: without it RowLink's click guard sees a
          button and leaves the click alone, so the one cell an operator is most
          likely to aim at is the one that does not open the row. */}
      {target ? (
        <HintTooltip
          hint={target}
          underline={false}
          passthrough
          className="min-w-0 flex-1 truncate"
        >
          <code data-verbatim className={subtextClass}>
            {target}
          </code>
        </HintTooltip>
      ) : (
        // In words rather than the em dash this used to be, matching the
        // reactor list's "no function set": a dash announces as nothing, and a
        // schedule that names no target is a declaration that fires nothing,
        // which is a fact the row holds rather than a value it is missing. An
        // unknown kind has no target vocabulary to speak in, so it says only
        // that nothing is set.
        <span className={cn(subtextClass, 'min-w-0 truncate')}>
          {kind === 'orchestration'
            ? 'no orchestration set'
            : kind === 'run'
              ? 'no function set'
              : 'no target set'}
        </span>
      )}
    </span>
  )
}

export function View() {
  const [search, setSearch] = useState('')
  // isPending, never v5's isLoading. `isLoading` is `isPending && isFetching`,
  // so a first load that is not in flight - an offline browser, a retry waiting
  // out its backoff - reports false and the page walked straight past its
  // skeleton into "no schedules yet", telling an operator their timetable is
  // empty on the evidence of a request that never left.
  const schedules = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())

  const query = search.trim().toLowerCase()
  const all = schedules.data ?? NO_SCHEDULES

  // Everything a row needs that is derived from the two queries, built once per
  // change in either of them rather than once per render. The search box
  // re-renders this page on every keystroke, and each of those used to resolve
  // every row's target against every orchestration (twice: the cell and the
  // haystack) and lowercase five strings per row to match against. Query data
  // is structurally shared, so these references only move when the
  // controlplane actually sends something different.
  //
  // The haystack keeps each field's own `includes` rather than one joined
  // string: joining would let a query match across the boundary between two
  // fields ("nightly 0" spanning the name and the cron), which the per-field
  // test never did.
  const rows = useMemo(() => {
    const names = orchestrationNames(orchestrations)
    return all.map((schedule) => {
      const target = scheduleTarget(schedule, names)
      return {
        schedule,
        target,
        haystack: [
          schedule.name.toLowerCase(),
          schedule.cron.toLowerCase(),
          schedule.kind.toLowerCase(),
          (cronPhrase(schedule.cron)?.text ?? '').toLowerCase(),
          target.toLowerCase(),
        ],
      }
    })
  }, [all, orchestrations])

  const shown = useMemo(
    () =>
      query === '' ? rows : rows.filter((row) => row.haystack.some((hay) => hay.includes(query))),
    [rows, query],
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search schedules" />
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>when</TableHead>
              <TableHead>fires</TableHead>
              <TableHead>next run</TableHead>
              <TableHead>last run</TableHead>
              {/* The chevron column is an affordance, not data, so it stays out
                  of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page spelled out
              above its rows. The order is the whole contract: a failed fetch
              reaching the empty branch renders "no schedules yet", which sends
              an operator to a konfig.hcl that is fine while the controlplane
              they cannot reach says nothing - the bug
              features/list-failure.test.tsx exists to catch. It also owns the
              aria-busy on the element whose content is swapped and the single
              skeleton announcement, neither of which this page carried. */}
          <ListBody
            state={schedules}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="schedules"
            empty={{
              icon: CalendarClock,
              title: 'no schedules yet',
              hint: "a schedule fires a function or an orchestration on a cron. declare one as a schedule block in your config repo's konfig.hcl; the controlplane syncs it here.",
            }}
          >
            {shown.map(({ schedule, target }) => (
              <ScheduleRow key={schedule.id} schedule={schedule} target={target} />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}

// A stable empty list, so `schedules.data ?? []` does not hand the memo above a
// fresh array (and so a fresh set of rows) on every render while pending.
const NO_SCHEDULES: Schedule[] = []

// One row, memoised on the schedule object and its resolved target. Both are
// referentially stable across keystrokes (the schedule comes from the query
// cache, the target is a string), so typing in the search box re-renders only
// the page shell and the rows entering or leaving the filter - not the
// tooltip, badge and date subtree of every schedule still on screen.
const ScheduleRow = memo(function ScheduleRow({
  schedule,
  target,
}: {
  schedule: Schedule
  target: string
}) {
  return (
    <RowLink to="/schedules/$scheduleId" params={{ scheduleId: schedule.id }}>
      {/* whitespace-normal on both of the first two cells, because
          TableCell is nowrap by default and these are the two that
          hold something long. A 62-character schedule name on one
          unbreakable line, beside a `when` cell one full sentence
          wide, left nothing for the column that says what the
          schedule actually fires - see When and RowFill below. Names
          here are hyphenated, so normal wrapping already breaks them
          at a hyphen; break-words is for the one written in
          underscores, which has no break opportunity at all.

          min-w-56, lowered from min-w-64. In a table with a RowFill
          the floor is not a floor, it is the column's width: auto
          layout answers `w-full` by giving every other column its
          min-content, and a hyphenated name's min-content is its
          longest segment ("production", ~75px), so whatever is
          written here is what the column takes. At 256px it took
          more than any name needed - `nightly-patch` sat in a 256px
          column - and the surplus came straight out of `fires`, the
          most descriptive column in the table. Rendered at all three
          values: 224px is where the 62-character name still wraps to
          the same three lines it did at 256px while `fires` gains
          32px of the function name back, and 192px is one step too
          far - the long name goes to four lines and its row stands
          taller than its neighbours again. */}
      <RowName
        to="/schedules/$scheduleId"
        params={{ scheduleId: schedule.id }}
        className="min-w-56 whitespace-normal break-words"
      >
        {schedule.name}
      </RowName>
      {/* A floor beside the whitespace-normal, because letting this
          cell wrap is only half of it. The `fires` column is the
          RowFill (`w-full max-w-0`), so it claims every spare pixel
          and this cell settles at its min-content - which, with the
          sentence wrapping, is the width of one cron expression
          (~100px). In the typical-content render that laddered every
          phrase: "every day at / 02:00 / controlplane / time / 0 2 *
          * *" was five lines in a 100px column, "on the 1st of the
          month at 01:30" six, and the rows stood 100px tall beside a
          `fires` cell and a `last run` cell that were one line each.
          min-w-52 is the width of the longest phrasing describeCron
          produces ("on the 1st of the month at 01:30"), so the
          sentence takes one line and the zone qualifier takes the
          second - the reading this cell was designed for. It is a
          floor, not a width: `every 15 minutes` still renders at two
          lines rather than being padded out. */}
      <TableCell className="min-w-52 whitespace-normal">
        <When cron={schedule.cron} />
      </TableCell>
      {/* An orchestration we have not synced yet falls back to its id,
          which truncates in the cell, so the full value stays readable
          on hover rather than being lost with it.

          min-w-48 because RowFill is `w-full max-w-0`: it claims the
          table's *spare* width, and when the other columns leave none
          it collapses to whatever its content can be squeezed to -
          which in the desktop render was a clipped badge and a target
          at zero width. The floor is on the inner div, which is what
          sets the cell's min-content, and it is the width of the
          widest kind badge plus enough of the target to recognise it;
          the rest is still on the hint. */}
      <RowFill className="min-w-48">
        <Fires schedule={schedule} target={target} />
      </RowFill>
      {/* The controlplane computes this on the clock the sweep fires on and
          sends an instant, so unlike the `when` cell it needs no zone
          qualifier: "in 8h" is true wherever the reader is, and the tooltip
          gives the time in their own zone. No next run means the expression
          can never fire, which the detail page explains. */}
      <TableCell className="text-muted-foreground">
        {schedule.next_run_at ? (
          <DateTooltip date={schedule.next_run_at} future />
        ) : (
          <span className={subtextClass}>never</span>
        )}
      </TableCell>
      {/* "never run" in words, the same reading the orchestrations list
          gives its own last-run column. This was an em dash, and the two
          tabs sit under one hub a click apart, so the same fact rendered
          two ways; a dash also announces as nothing at all, while a
          schedule that has never fired is something the row does know
          and usually the reason an operator is scanning the column. */}
      <TableCell className="text-muted-foreground">
        {schedule.last_run_at ? (
          <DateTooltip date={schedule.last_run_at} />
        ) : (
          <span className={subtextClass}>never run</span>
        )}
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})
