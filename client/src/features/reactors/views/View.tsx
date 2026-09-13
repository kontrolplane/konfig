import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Zap } from 'lucide-react'
import type { Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/features/reactors/queries'
import {
  actsOnNoAgent,
  deadPatternReason,
  reactorPattern,
  reactorTarget,
  unknownFunction,
} from '@/features/reactors/reactor'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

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

// What firing means, as the row's second half: the action, then what it lands
// on. Together with the pattern the row reads as the rule does ("on this event,
// do this") instead of leaving an operator to join four columns in their head.
function Effect({ reactor }: { reactor: Reactor }) {
  const target = reactorTarget(reactor)

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Badge variant="secondary" className="shrink-0">
        {reactor.action}
      </Badge>
      {target ? (
        // The full value goes through HintTooltip rather than a native `title`,
        // for the reasons DeadMark states twenty lines up: `title` arrives after
        // a browser-owned delay, cannot be styled, is unreachable by keyboard,
        // ignores the console's disable-tooltips preference, and DateTooltip
        // adds that it stacks a second browser tooltip over the styled one. A
        // truncated webhook url is exactly the value an operator needs in full.
        // `passthrough` keeps the row's click working through the trigger.
        <HintTooltip
          hint={target}
          underline={false}
          passthrough
          className="min-w-0"
          contentClassName="max-w-md break-all"
        >
          <code className="block truncate text-ui text-muted-foreground">{target}</code>
        </HintTooltip>
      ) : (
        // A converge names no target of its own: it re-applies the desired state
        // of whichever agent the matched event came from.
        <span className="min-w-0 truncate text-ui text-muted-foreground">
          {actsOnNoAgent(reactor) ? 'no agent to act on' : "the event's agent"}
        </span>
      )}
    </span>
  )
}

export function View() {
  const [search, setSearch] = useState('')
  const { data: reactors, isLoading, isError } = useQuery(reactorsQuery())

  const query = search.trim().toLowerCase()
  const all = reactors ?? []
  // The action is in the predicate because it is on screen: the "do this"
  // column renders `webhook` or `converge` as a Badge on every row, and typing
  // either of them returned "no matches" against a table that was visibly full
  // of them.
  const shown = all.filter(
    (r) =>
      query === '' ||
      r.name.toLowerCase().includes(query) ||
      reactorPattern(r).toLowerCase().includes(query) ||
      reactorTarget(r).toLowerCase().includes(query) ||
      r.action.toLowerCase().includes(query),
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search reactors" />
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
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch is not an empty rule set: "no reactors yet" would
                send an operator to their konfig.hcl instead of to the
                controlplane they cannot reach. */}
            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="reactors" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Zap}
                title="no reactors yet"
                hint="a reactor turns a fleet event into an action. declare one as a reactor block in your config repo's konfig.hcl; the controlplane syncs it here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="reactors" />
            )}

            {shown.map((reactor) => (
              <RowLink
                key={reactor.id}
                to="/reactors/$reactorId"
                params={{ reactorId: reactor.id }}
              >
                <RowName to="/reactors/$reactorId" params={{ reactorId: reactor.id }}>
                  {reactor.name}
                </RowName>
                <TableCell>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Pattern reactor={reactor} />
                    <DeadMark reactor={reactor} />
                  </span>
                </TableCell>
                <RowFill>
                  <Effect reactor={reactor} />
                </RowFill>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={reactor.updated_at} />
                </TableCell>
                <RowChevron />
              </RowLink>
            ))}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
