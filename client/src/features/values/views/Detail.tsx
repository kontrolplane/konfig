import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Braces,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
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
  looksSensitive,
  markerCounts,
  markerDisplay,
  matchedAgents,
  valueKind,
  type KeyClash,
  type ValueKind,
} from '@/features/values/values'
import { copyToClipboard } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { DeclaredIn } from '@/components/DeclaredIn'
import { HintTooltip } from '@/components/HintTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
  DetailColumns,
  DetailEmpty,
  DetailError,
  DetailNotFound,
  DetailPage,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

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

// The set that beats this key where it lands, if any. Lifted out of clashNote
// because the row needs the same answer the note gives: a value the page is
// about to say is overridden must not render at full strength above that
// sentence, or a card of twelve keys gives no signal about which two are dead.
function overridingClash(clashes: KeyClash[], known: boolean): KeyClash | undefined {
  return clashes.find((clash) => clash.wins && (clash.agents.length > 0 || !known))
}

// The one line under a key that says who decides it. With the fleet's facts in
// hand this is a fact, not a caveat: a clash only matters on agents both sets
// match, so a set that shares no agent is called out as harmless.
//
// Nothing beats this set here. Say so only when something else declares the
// key, so the row stays quiet when there is nothing to know.
function clashNote(clashes: KeyClash[], known: boolean): ReactNode {
  const winner = overridingClash(clashes, known)

  if (winner) {
    return (
      <>
        {/* A badge rather than the colour of the sentence alone: "this key never
            takes effect" is the one thing in the card worth spotting at a
            glance, and it has to survive greyscale and a reader who is scanning
            rather than reading. */}
        <Badge variant="warning" className="font-normal">
          overridden
        </Badge>
        <span className="text-foreground/70">by</span> <ClashLink clash={winner} />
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
        className="prose-link break-words"
      >
        {clash.other.name}
      </Link>
      <span className="tabular-nums">priority {clash.other.priority}</span>
    </span>
  )
}

// One key/value pair. The key column is shared across every row (a subgrid), so
// keys and values line up into two readable columns however long the values are.
//
// A literal whose key names a credential is masked until it is asked for. The
// marker forms were the only thing this page ever defended, so a token somebody
// declared as a plain literal was printed in full, at full strength, to anyone
// with read access and to whatever was on the screen behind them. The pattern
// is the agent enrolment token's (features/access/components/AgentTokenSection):
// masked by default, one toggle to reveal, and copy that works either way -
// the operator who needs the value never has to put it on screen to get it.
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
  const beaten = clashes ? overridingClash(clashes, known) : undefined

  const sensitive = looksSensitive(entry.key, entry.value)
  const [revealed, setRevealed] = useState(false)
  const masked = sensitive && !revealed

  return (
    <div
      className={`col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5 transition-colors hover:bg-muted/20 ${
        first ? '' : 'border-t border-border'
      }`}
    >
      <dt className="min-w-0">
        <code className="break-all text-ui text-muted-foreground">{entry.key}</code>
      </dt>
      <dd className="min-w-0">
        <div className="flex items-baseline gap-2">
          {marker && (
            // HintTooltip rather than a Badge with a tabIndex inside a bare
            // trigger: a focusable span has no role, so the sentence that says
            // what a sealed value *is* was announced as the bare word "sealed",
            // and vanished entirely for anyone who had turned tooltips off
            // while the dead tab stop stayed behind.
            <HintTooltip hint={marker.label} underline={false} className="shrink-0">
              <Badge variant="secondary" className="font-normal">
                <marker.icon aria-hidden />
                {marker.short}
              </Badge>
            </HintTooltip>
          )}
          <code
            className={`min-w-0 font-mono text-ui ${marker ? 'truncate text-muted-foreground' : 'break-all'} ${
              /* Muted and struck through when another set decides this key on
                 every agent it reaches: the note below says so in words, and
                 the value itself should not be the loudest thing in a row that
                 never takes effect. */
              beaten ? 'text-muted-foreground line-through decoration-1' : ''
            }`}
          >
            {masked ? '••••••••' : markerDisplay(entry.value)}
          </code>
          <div className="ml-auto flex shrink-0 items-center gap-0.5 self-center">
            {sensitive && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`${revealed ? 'hide' : 'reveal'} ${entry.key}`}
                onClick={() => setRevealed((v) => !v)}
                className="text-muted-foreground/60 hover:text-foreground"
              >
                {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </Button>
            )}
            {/* Copy works while masked: putting a credential on the clipboard is
                what an operator came for, and revealing it first only adds a
                step that leaves it on the screen. */}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`copy ${entry.key}`}
              onClick={() => copyToClipboard(entry.value, `${entry.key} copied`)}
              className="text-muted-foreground/60 hover:text-foreground"
            >
              <Copy aria-hidden />
            </Button>
          </div>
        </div>

        {note && (
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui text-muted-foreground">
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
  // clashesFor walks every other set x every key x every matched agent, and the
  // fleet query polls every ten seconds: without this the whole graph was
  // rebuilt on every poll, and again on every keystroke that re-rendered the
  // page, to produce the answer it had just produced.
  const clashes = useMemo(() => clashesFor(value, all, agents), [value, all, agents])
  const matched = useMemo(() => matchedAgents(value, agents), [value, agents])

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(value, entries.length, matched.length, known)} docs="targeting">
        <p>
          these keys are merged with every other set matching the same agent, highest priority last,
          and the result is what <code className="text-ui">value.&lt;key&gt;</code> resolves to in
          that agent&apos;s{' '}
          <Link to="/profiles" className="prose-link">
            profile
          </Link>{' '}
          and{' '}
          <Link to="/modules" className="prose-link">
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
                  <span className="text-ui tabular-nums text-muted-foreground">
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
                /* A plain Card with a `ul`, not DetailCard: DetailCard renders a
                   `dl`, which only admits dt/dd, and this section is a list of
                   links - the same fix the agent detail page's configuration
                   card already carries. */
                <Card className="gap-0 p-0">
                  <ul className="divide-y divide-border">
                    {matched.map((agent) => (
                      <li key={agent.id}>
                        <Link
                          to="/agents/$agentId"
                          params={{ agentId: agent.id }}
                          className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                        >
                          <span className="min-w-0 truncate font-medium">{agent.name}</span>
                          <ChevronRight
                            aria-hidden
                            className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                          />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </DetailSection>

            <p className="text-ui text-muted-foreground">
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
              // One click puts every key in the set on the clipboard, masked
              // ones included, so the toast says what actually left the page
              // rather than the neutral "data copied" it used to.
              <Button
                type="button"
                variant="link"
                size="sm"
                className="px-0 text-muted-foreground"
                onClick={() =>
                  copyToClipboard(
                    JSON.stringify(value.data ?? {}, null, 2),
                    `${entries.length} key${entries.length === 1 ? '' : 's'} copied as json`,
                  )
                }
              >
                copy as json
              </Button>
            )
          }
        >
          {entries.length === 0 ? (
            <DetailEmpty>this value set carries no keys.</DetailEmpty>
          ) : (
            // DetailCard owns the `dl` and takes the subgrid as listClassName,
            // which is what the module page's parameter card already does: this
            // page was hand-rebuilding the same card one import lower down.
            <DetailCard listClassName="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)]">
              {entries.map((entry, i) => (
                <DataRow
                  key={entry.key}
                  entry={entry}
                  clashes={clashes.get(entry.key)}
                  known={known}
                  first={i === 0}
                />
              ))}
            </DetailCard>
          )}

          {/* Where this set is declared, and that it is not edited here. A
              `Value` carries no document_path yet (unlike a Profile or a
              Module), so this renders the source-level half of the line: the
              read-only rule is the part an operator staring at a wrong key
              needs, and it does not depend on the filename. */}
          <DeclaredIn />
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

// The fleet's facts turn "these two sets share a key" into "this key is
// overridden on this agent"; until they load, the wording stays conditional.
//
// A failed fetch is not a deleted value set: "not found" would send the
// operator hunting through the git source for a change nobody made.
export function View() {
  const { valueId } = useParams({ strict: false })
  const { data: values, isPending, isError } = useQuery(valuesQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const value = values?.find((v) => v.id === valueId)

  if (isPending) return <DetailSkeleton />
  // DetailError rather than a fourth hand-built copy of the same card: it is the
  // component this page's block was written before, and the wording of "the
  // controlplane did not answer" had already drifted apart across five pages.
  if (isError)
    return (
      <DetailError backTo="/values" backLabel="values">
        values could not be loaded
      </DetailError>
    )
  if (!value)
    return (
      <DetailNotFound backTo="/values" backLabel="values">
        value not found
      </DetailNotFound>
    )

  const data = value.data ?? {}
  const keys = Object.keys(data).length
  const { sealed, resolved } = markerCounts(data)
  const matched = matchedAgents(value, agents ?? [])

  return (
    <DetailPage
      backTo="/values"
      backLabel="values"
      // data-verbatim: the chrome rule lowercases every h1, which is right for
      // the words the console wrote and wrong for a name somebody else chose - a
      // set called `Web-Prod` read as `web-prod` here while the list row one
      // click away showed it as declared.
      title={<span data-verbatim>{value.name}</span>}
      badges={<Badge variant="secondary">priority {value.priority}</Badge>}
      meta={[
        // A selector can name several facts, so it has to be allowed to break
        // rather than push the meta line off a narrow screen.
        <code className="break-all text-ui">{selectorSummary(value.selector)}</code>,
        `${keys} key${keys === 1 ? '' : 's'}`,
        // Two facts, not one: a sealed box is a secret and an env:// / file://
        // reference is a dereference into the controlplane's own environment.
        // Counting both behind one Lock over-reported how much of the set is
        // actually sealed.
        sealed > 0 && (
          <>
            <Lock aria-hidden className="size-3" />
            {sealed} sealed
          </>
        ),
        resolved > 0 && (
          <>
            <Terminal aria-hidden className="size-3" />
            {resolved} resolved at dispatch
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
