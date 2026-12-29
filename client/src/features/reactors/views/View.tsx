import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Zap } from 'lucide-react'
import type { Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/features/reactors/queries'
import {
  actsOnNoAgent,
  deadPatternReason,
  reactorEffect,
  reactorPattern,
  reactorTarget,
  unknownFunction,
  unrecognisedAction,
} from '@/features/reactors/reactor'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { subtextClass } from '@/components/typography'
import { ListBody, ListCard, ListSearch, RowChevron, RowLink, RowName } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 5

// The pattern as the two fields it really is. An unset side is a wildcard, and
// in a column an operator scans it should say so in words rather than in
// konfig's "*": the same wording the reactor detail page gives its category and
// event rows. reactorPattern stays the form the search box matches, so a "*.*"
// query still finds the rule.
// A reactor that can never fire is marked in the list as well as on its detail
// page: the list is where an operator scans for the one rule that is not doing
// its job, and a dead pattern is invisible everywhere else - it parses, it syncs,
// and nothing ever reports that it matched nothing.
function DeadMark({ reactor }: { reactor: Reactor }) {
  const reason = deadPatternReason(reactor) ?? unknownFunction(reactor)
  if (!reason) return null

  // The hint goes through HintTooltip rather than a native `title`: this is the
  // most important mark in the table, and `title` arrives after a browser-owned
  // delay, cannot be styled, is unreachable by keyboard, and ignores the console's
  // disable-tooltips preference. The sr-only sentence stays, so the warning is
  // never colour alone.
  return (
    <HintTooltip
      hint={`never fires: ${reason}`}
      underline={false}
      className="inline-flex shrink-0 items-center text-destructive"
    >
      <AlertTriangle aria-hidden className="size-3.5" />
    </HintTooltip>
  )
}

function Pattern({ reactor }: { reactor: Reactor }) {
  return (
    <code className="text-ui">
      {reactor.category || <span className="text-muted-foreground">any</span>}
      <span className="text-muted-foreground/50">.</span>
      {reactor.event || <span className="text-muted-foreground">any</span>}
    </code>
  )
}

// The second half of the row: what the action lands on, worded per action kind
// rather than as "whatever reactorTarget answered, and converge's sentence if it
// answered nothing".
//
// That fallback is what made this the worst cell on the page. An empty target is
// four different facts - a converge has none by design, a run or a webhook is
// missing the one it needs, and an action this build does not recognise has none
// the console can name - and collapsing them meant an unrecognised action from a
// newer controlplane read as "the event's agent", which is converge's wording
// for re-applying desired state to a host.
function EffectTarget({ reactor }: { reactor: Reactor }) {
  const effect = reactorEffect(reactor)
  const quiet = cn(subtextClass, 'min-w-0 truncate')

  if (effect.kind === 'unknown')
    return (
      <HintTooltip
        hint={unrecognisedAction(reactor)}
        underline={false}
        className={cn(quiet, 'text-warning')}
      >
        this console cannot say
      </HintTooltip>
    )

  // A converge names no target of its own: it re-applies the desired state of
  // whichever agent the matched event came from.
  if (effect.kind === 'converge')
    return (
      <span className={quiet}>
        {actsOnNoAgent(reactor) ? 'no agent to act on' : "the event's agent"}
      </span>
    )

  const target = effect.kind === 'run' ? effect.function : effect.url
  if (!target)
    return <span className={quiet}>{effect.kind === 'run' ? 'no function set' : 'no url set'}</span>

  return (
    <code className={quiet} title={target}>
      {target}
    </code>
  )
}

// What firing means, as the row's second half: the action, then what it lands
// on. Together with the pattern the row reads as the rule does ("on this event,
// do this") instead of leaving an operator to join four columns in their head.
function Effect({ reactor }: { reactor: Reactor }) {
  const unrecognised = unrecognisedAction(reactor) !== null

  return (
    // flex-wrap on the unrecognised case only, which is what the render forced.
    // The three known actions are short words this repo chose, so the row is one
    // line and the target truncates beside them; wrapping unconditionally would
    // have put every long url and function on a second line, because a flex line
    // breaks on an item's max-content size and the target's is the whole value.
    <span className={cn('flex min-w-0 items-center gap-2', unrecognised && 'flex-wrap gap-y-1')}>
      {/* data-verbatim because the badge holds the action string the
          controlplane sent and index.css lowercases every badge as chrome. The
          three actions this build knows are lowercase already, so the attribute
          only ever shows on the case it exists for - an action declared against
          a newer controlplane, which has to reach the operator spelled the way
          the repo spelled it.

          The warning variant is the other half: the row cannot say what this
          action does, and a secondary badge (§12's "no outcome to report") would
          make an action the console does not understand look as settled as a
          converge.

          shape="block" for that same case, because a `pill` is built for one
          short word and this is the one badge in the console holding unbounded
          data. In the render a 37-character action came out as
          "quarantine_and_notify_security_o" - cut mid-token by the pill's own
          overflow-hidden, with no ellipsis and nothing to say it had been cut -
          and its max-content width starved the sibling, so "this console cannot
          say", the whole point of the row, rendered at zero width and was
          invisible. Truncating the badge at the call site was the other option
          and is what §3 of the layout audit says not to do: it patches one of
          the pill's three failure modes and finds the next.

          `wrap-anywhere` instead of `shrink-0` is the half that was missing,
          and block alone did not fix it: the cell was RowFill, whose inner div
          is `truncate`, and with shrink-0 on it the 37-character action still
          came out cut at "quarantine_and_notify_security_o" - the same cut, now
          by that div's overflow-hidden - because a shrink-0 flex item whose
          text has no break opportunity in it has a min-content of the whole
          token, so `max-w-full` never bound. shrink-0 stays on the pill, where the
          content is one of three words this repo chose and must not wrap;
          `overflow-wrap: anywhere` is the one value that lowers min-content,
          which is right for an opaque wire token and wrong for the pattern
          beside it. Same pairing as the schedules list's kind badge. */}
      <Badge
        data-verbatim
        shape={unrecognised ? 'block' : 'pill'}
        variant={unrecognised ? 'warning' : 'secondary'}
        className={unrecognised ? 'wrap-anywhere' : 'shrink-0'}
      >
        {reactor.action}
      </Badge>
      <EffectTarget reactor={reactor} />
    </span>
  )
}

export function View() {
  const [search, setSearch] = useState('')
  // Debounced through the shared hook, and not because of a request: this page
  // filters the list it already holds, so there is no query keyed on the text.
  // What the pause buys is the table - every row rebuilds its pattern and its
  // target to be matched against, and the dead-pattern and unknown-function
  // checks re-run per row - so a keystroke that re-filters is a keystroke that
  // re-renders every row. The input is not debounced, so typing stays immediate.
  const [query, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 300)

  // isPending, not isLoading. v5's isLoading is `isPending && isFetching`, and
  // the difference is not academic: a first load that is paused rather than in
  // flight - an offline browser, a retry sitting out its backoff - leaves
  // isLoading false with no data at all, so the branch walked straight past the
  // skeleton into "no reactors yet" and told an operator on a dropped connection
  // that the automation they rely on is declared nowhere. ListBody takes the two
  // flags and owns the order.
  const { data: reactors, isPending, isError, refetch, isFetching } = useQuery(reactorsQuery())

  const all = reactors ?? NO_REACTORS

  // The lowercased haystack per reactor, built once per change in the list
  // rather than on every render. The debounce above decides how often the
  // filter runs; this decides what each run costs, which was a pattern string, a
  // target lookup and three toLowerCase calls per reactor per pass. Kept as
  // separate fields so a query can no more match across the name/pattern
  // boundary than it could before.
  const haystacks = useMemo(
    () =>
      all.map((reactor) => ({
        reactor,
        haystack: [
          reactor.name.toLowerCase(),
          reactorPattern(reactor).toLowerCase(),
          reactorTarget(reactor).toLowerCase(),
        ],
      })),
    [all],
  )

  const shown = useMemo(
    () =>
      haystacks
        .filter(({ haystack }) => query === '' || haystack.some((hay) => hay.includes(query)))
        .map(({ reactor }) => reactor),
    [haystacks, query],
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search reactors">
          {/* The pause between the last keystroke and the table catching up,
              said out loud. Not "loading": nothing is being fetched, and the
              rows on screen are the previous filter's. */}
          {filtering && (
            <span role="status" className={subtextClass}>
              filtering…
            </span>
          )}
        </ListSearch>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              {/* Named for how the rule reads rather than for the fields it
                  stores: "on"/"action"/"target" made an operator reassemble the
                  sentence the reactor already is. */}
              <TableHead>when this event</TableHead>
              <TableHead>do this</TableHead>
              <TableHead>updated</TableHead>
              {/* The chevron column is an affordance, not data, so it stays out
                  of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to spell
              out above its rows. Their order is the whole contract - a failed
              fetch reaching the empty branch renders "no reactors yet" on an
              unreachable controlplane, sending an operator to a konfig.hcl that
              is fine while the broken thing says nothing - and it is now written
              once in List.tsx instead of once here. It also owns the aria-busy
              on the element whose content is swapped and the single skeleton
              announcement, neither of which this page carried. The copy is
              unchanged: features/list-failure.test.tsx pins both sentences. */}
          <ListBody
            state={{ isPending, isError, refetch, isFetching }}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="reactors"
            empty={{
              icon: Zap,
              title: 'no reactors yet',
              hint: "a reactor turns a fleet event into an action. declare one as a reactor block in your config repo's konfig.hcl; the controlplane syncs it here.",
            }}
          >
            {shown.map((reactor) => (
              <ReactorRow key={reactor.id} reactor={reactor} />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}

// A stable empty list, so a pending query does not hand the memo above a fresh
// array on every render.
const NO_REACTORS: Reactor[] = []

// One row, memoised on the reactor object, which the query cache keeps
// referentially stable until the controlplane sends a different one. The
// `filtering…` status flips on the first keystroke and again when the debounce
// settles, and each flip re-renders the page; without this every row re-ran its
// dead-pattern and unknown-function checks and rebuilt its tooltips for a
// table whose contents had not changed.
const ReactorRow = memo(function ReactorRow({ reactor }: { reactor: Reactor }) {
  return (
    <RowLink to="/reactors/$reactorId" params={{ reactorId: reactor.id }}>
      {/* whitespace-normal with a floor, because TableCell is nowrap
          by default: a 61-character reactor name on one unbreakable
          line pinned the table ~700px wide, and at a 560px container
          (a 1000px window beside the 18rem sidebar) the render showed
          the name column alone - `when this event` half cut and `do
          this`, `updated` and the chevron scrolled out of the card
          entirely. Names here are hyphenated so normal wrapping
          already breaks them; break-words is for the one written in
          underscores. Same treatment as the schedules list, which
          holds the same kind of name. */}
      <RowName
        to="/reactors/$reactorId"
        params={{ reactorId: reactor.id }}
        className="min-w-56 whitespace-normal break-words"
      >
        {reactor.name}
      </RowName>
      <TableCell>
        <span className="flex min-w-0 items-center gap-1.5">
          <Pattern reactor={reactor} />
          <DeadMark reactor={reactor} />
        </span>
      </TableCell>
      {/* A floor and a cap on the cell, rather than RowFill.
          RowFill is `w-full max-w-0` with a `truncate` div inside,
          and max-width caps a column's min-content contribution as
          well as its max-content one: the column is allowed to be
          zero. With the name beside it wrapping, the table then fit
          the card at a 560px container with nothing left for this
          column, and the div - floored at min-w-48 on the render
          before this one - overflowed its zero-width cell and painted
          the webhook url straight through "5h ago" in the column next
          to it. A floor on the *cell* is what reserves width, and the
          cap is what keeps an 80-character url from pinning the table
          to its max-content; between the two the column holds its
          ground and the table's own container scrolls (ui/table).
          Losing the fill column costs nothing here: with no `w-full`
          anywhere, auto layout hands the spare width back to the name,
          which stops wrapping at a laptop width.

          That absence is also what keeps the `max-w-md` above alive.
          Against a RowFill it would be dead code - auto layout
          answers `w-full` by handing every other column its
          min-content, so a sibling's max-width never gets to bind -
          and it is only because this table has no fill column that
          the cap does anything.

          Both min-w-56 floors here were re-rendered with each one
          removed: at desktop the layout came back unchanged, because
          with no fill column auto layout was already giving these
          two columns more than 224px from their own max-content. So
          the floors cost the typical row nothing (§8 defect 6 does
          not apply) and still hold the narrow container they were
          added for. Two 224px floors in one table reads like a lot
          and measures as nothing. */}
      <TableCell className="max-w-md min-w-56 whitespace-normal">
        <Effect reactor={reactor} />
      </TableCell>
      <TableCell className="text-muted-foreground">
        <DateTooltip date={reactor.updated_at} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})
