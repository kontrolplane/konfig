import type { ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Braces,
  ChevronRight,
  Copy,
  FileBracesCorner,
  FileKey,
  Lock,
  Server,
  Terminal,
} from 'lucide-react'
import type { Agent, Value } from '@/lib/api/types'
import { valuesQuery } from '@/features/values/queries'
import { agentsQuery } from '@/features/agents/queries'
import { selectorSummary, summariseAgents } from '@/lib/selector'
import {
  clashesFor,
  isMarker,
  matchedAgents,
  valueKind,
  type KeyClash,
  type ValueKind,
} from '@/features/values/values'
import { copyToClipboard } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
  DetailColumns,
  DetailEmpty,
  DetailNotFound,
  DetailPage,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// A value the controlplane resolves at dispatch rather than a literal: a sealed
// ENC[...] box, or an env:// / file:// reference into the controlplane's own
// environment. The console never sees the plaintext, so it labels the marker.
// The short word carries the meaning on its own: an ENC[...] ciphertext is an
// unreadable blob, and an operator scanning the card should not have to decode
// it (or hover) to see that the key is sealed rather than mangled.
const MARKER: Record<
  Exclude<ValueKind, 'literal'>,
  { icon: typeof Lock; short: string; label: string }
> = {
  sealed: {
    icon: Lock,
    short: 'sealed',
    label: 'sealed secret, opened by the controlplane at dispatch',
  },
  env: {
    icon: Terminal,
    short: 'from env',
    label: "read from the controlplane's environment at dispatch",
  },
  file: {
    icon: FileKey,
    short: 'from file',
    label: "read from the controlplane's filesystem at dispatch",
  },
}

// The one line under a key that says who decides it. With the fleet's facts in
// hand this is a fact, not a caveat: a clash only matters on agents both sets
// match, so a set that shares no agent is called out as harmless.
function clashNote(clashes: KeyClash[], known: boolean): ReactNode {
  const beaten = clashes.filter((clash) => clash.wins && (clash.agents.length > 0 || !known))
  const winner = beaten[0]

  if (winner) {
    return (
      <>
        <span className="text-foreground/70">overridden by</span> <ClashLink clash={winner} />
        {known ? (
          <span className="text-muted-foreground/70">on {summariseAgents(winner.agents)}</span>
        ) : (
          <span className="text-muted-foreground/70">where both match an agent</span>
        )}
        {winner.tie && (
          <span className="text-muted-foreground/70">(same priority, decided by name)</span>
        )}
      </>
    )
  }

  // Nothing beats this set here. Say so only when something else declares the
  // key, so the row stays quiet when there is nothing to know.
  const overlapping = clashes.filter((clash) => clash.agents.length > 0)
  if (overlapping.length > 0) {
    return (
      <>
        wins over <ClashLink clash={overlapping[0]} />
        <span className="text-muted-foreground/70">
          on {summariseAgents(overlapping[0].agents)}
        </span>
      </>
    )
  }

  if (!known) return null

  return (
    <>
      also declared by <ClashLink clash={clashes[0]} />
      <span className="text-muted-foreground/70">
        (no agent matches both, so neither overrides the other)
      </span>
    </>
  )
}

function ClashLink({ clash }: { clash: KeyClash }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Link
        to="/values/$valueId"
        params={{ valueId: clash.other.id }}
        className="break-words underline underline-offset-4 hover:text-foreground"
      >
        {clash.other.name}
      </Link>
      <span className="tabular-nums">priority {clash.other.priority}</span>
    </span>
  )
}

// One key/value pair. The key column is shared across every row (a subgrid), so
// keys and values line up into two readable columns however long the values are.
function DataRow({
  entry,
  clashes,
  known,
  first,
}: {
  entry: { key: string; value: string }
  clashes?: KeyClash[]
  known: boolean
  first: boolean
}) {
  const kind = valueKind(entry.value)
  const marker = kind === 'literal' ? undefined : MARKER[kind]
  const note = clashes ? clashNote(clashes, known) : null

  return (
    <div
      className={`col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5 transition-colors hover:bg-muted/20 ${
        first ? '' : 'border-t border-border'
      }`}
    >
      <dt className="min-w-0">
        <code className="break-all text-xs text-muted-foreground">{entry.key}</code>
      </dt>
      <dd className="min-w-0">
        <div className="flex items-baseline gap-2">
          {marker && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge tabIndex={0} variant="secondary" className="shrink-0 font-normal">
                  <marker.icon aria-hidden />
                  {marker.short}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>{marker.label}</TooltipContent>
            </Tooltip>
          )}
          <code
            className={`break-all font-mono text-[13px] ${marker ? 'text-muted-foreground' : ''}`}
          >
            {entry.value}
          </code>
          <button
            type="button"
            onClick={() => copyToClipboard(entry.value, `${entry.key} copied`)}
            aria-label={`copy ${entry.key}`}
            className="ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground/60 outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Copy aria-hidden className="size-3" />
          </button>
        </div>

        {note && (
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {note}
          </p>
        )}
      </dd>
    </div>
  )
}

// This value set's own place in the configuration model: the facts that select
// it, the set, the keys it contributes, and the agents those keys land on. The
// same chain the values list draws generically, with this set's numbers in it.
function stages(value: Value, keys: number, matched: number, known: boolean): FlowStage[] {
  return [
    { label: selectorSummary(value.selector), hint: 'facts', icon: Server },
    { label: value.name, hint: `priority ${value.priority}`, icon: Braces, subject: true },
    {
      label: `${keys} key${keys === 1 ? '' : 's'}`,
      hint: 'as value.<key>',
      icon: FileBracesCorner,
    },
    {
      label: known ? `${matched} agent${matched === 1 ? '' : 's'}` : 'matching agents',
      icon: Server,
    },
  ]
}

function ValueDetail({
  value,
  all,
  agents,
  known,
  fleetFailed,
}: {
  value: Value
  all: Value[]
  agents: Agent[]
  known: boolean
  // The fleet fetch failed rather than merely not having landed yet: "loading…"
  // would leave an operator waiting on a request that is never coming back.
  fleetFailed: boolean
}) {
  const entries = Object.entries(value.data ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => ({ key, value: v }))
  const clashes = clashesFor(value, all, agents)
  const matched = matchedAgents(value, agents)

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(value, entries.length, matched.length, known)}>
        <p>
          these keys are merged with every other set matching the same agent, highest priority last,
          and the result is what <code className="text-xs">value.&lt;key&gt;</code> resolves to in
          that agent&apos;s{' '}
          <Link to="/profiles" className="underline underline-offset-4 hover:text-foreground">
            profile
          </Link>{' '}
          and{' '}
          <Link to="/modules" className="underline underline-offset-4 hover:text-foreground">
            module
          </Link>{' '}
          documents. a value set reaches an agent on its own selector, not through a profile, so
          these two sides are targeted separately.
        </p>
      </FlowPanel>

      <DetailColumns
        aside={
          <>
            <DetailSection label="targets">
              <SelectorCard selector={value.selector} subject="this value set" />
            </DetailSection>

            <DetailSection
              label="applies to"
              action={
                known && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {matched.length} of {agents.length}
                  </span>
                )
              }
            >
              {fleetFailed ? (
                <DetailEmpty>
                  could not load the fleet, so which agents these keys land on is unknown.
                </DetailEmpty>
              ) : !known ? (
                <DetailEmpty>loading the fleet to work out which agents this lands on…</DetailEmpty>
              ) : matched.length === 0 ? (
                <DetailEmpty>
                  no agent matches this selector, so none of these keys reach a machine today.
                </DetailEmpty>
              ) : (
                <DetailCard>
                  {matched.map((agent) => (
                    <Link
                      key={agent.id}
                      to="/agents/$agentId"
                      params={{ agentId: agent.id }}
                      className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 truncate font-medium">{agent.name}</span>
                      <ChevronRight
                        aria-hidden
                        className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                      />
                    </Link>
                  ))}
                </DetailCard>
              )}
            </DetailSection>

            <p className="text-xs text-muted-foreground">
              created <DateTooltip date={value.created_at} /> &middot; updated{' '}
              <DateTooltip date={value.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection
          label="data"
          action={
            entries.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  copyToClipboard(JSON.stringify(value.data ?? {}, null, 2), 'data copied as json')
                }
                className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                copy as json
              </button>
            )
          }
        >
          {entries.length === 0 ? (
            <DetailEmpty>this value set carries no keys.</DetailEmpty>
          ) : (
            <Card className="gap-0 p-0">
              <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)]">
                {entries.map((entry, i) => (
                  <DataRow
                    key={entry.key}
                    entry={entry}
                    clashes={clashes.get(entry.key)}
                    known={known}
                    first={i === 0}
                  />
                ))}
              </dl>
            </Card>
          )}
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

export function View() {
  const { valueId } = useParams({ strict: false })
  const { data: values, isPending, isError } = useQuery(valuesQuery())
  // The fleet's facts turn "these two sets share a key" into "this key is
  // overridden on this agent"; until they load, the wording stays conditional.
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const value = values?.find((v) => v.id === valueId)

  if (isPending) return <DetailSkeleton />
  // A failed fetch is not a deleted value set: "not found" would send the
  // operator hunting through the git source for a change nobody made.
  if (isError)
    return (
      <Card className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="font-medium">could not load values</p>
        <p className="text-sm text-muted-foreground">
          the controlplane did not answer.{' '}
          <Link to="/values" className="underline underline-offset-4">
            back to values
          </Link>
        </p>
      </Card>
    )
  if (!value)
    return (
      <DetailNotFound backTo="/values" backLabel="values">
        value not found
      </DetailNotFound>
    )

  const data = value.data ?? {}
  const keys = Object.keys(data).length
  const markers = Object.values(data).filter(isMarker).length
  const matched = matchedAgents(value, agents ?? [])

  return (
    <DetailPage
      backTo="/values"
      backLabel="values"
      title={value.name}
      badges={<Badge variant="secondary">priority {value.priority}</Badge>}
      meta={[
        // A selector can name several facts, so it has to be allowed to break
        // rather than push the meta line off a narrow screen.
        <code className="break-all text-xs">{selectorSummary(value.selector)}</code>,
        `${keys} key${keys === 1 ? '' : 's'}`,
        markers > 0 && (
          <>
            <Lock aria-hidden className="size-3" />
            {markers} resolved at dispatch
          </>
        ),
        fleetKnown && `${matched.length} agent${matched.length === 1 ? '' : 's'}`,
        <>
          updated <DateTooltip date={value.updated_at} />
        </>,
      ]}
    >
      <ValueDetail
        value={value}
        all={values ?? []}
        agents={agents ?? []}
        known={fleetKnown}
        fleetFailed={fleetFailed}
      />
    </DetailPage>
  )
}
