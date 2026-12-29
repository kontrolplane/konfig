import { memo, useMemo, type ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Braces,
  ChevronRight,
  Copy,
  FileBracesCorner,
  FileKey,
  Lock,
  Server,
  ServerOff,
  Terminal,
} from 'lucide-react'
import type { Agent, Value } from '@/lib/api/types'
import { valuesQuery } from '@/features/values/queries'
import { agentsQuery } from '@/features/agents/queries'
import { selectorSummary, summariseAgents } from '@/lib/selector'
import {
  clashesFor,
  dataAsJson,
  entriesOf,
  fullText,
  matchedAgents,
  ENTRY_RENDER_LIMIT,
  VALUE_RENDER_LIMIT,
  type KeyClash,
  type ValueEntry,
  type ValueKind,
} from '@/features/values/values'
import { cn, copyToClipboard } from '@/lib/utils'
import { subtextClass } from '@/components/typography'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailColumns,
  DetailEmpty,
  DetailPage,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { PanelError, PanelSkeleton } from '@/components/PanelStates'

// A value the controlplane resolves at dispatch rather than a literal: a sealed
// ENC[...] box, or an env:// / file:// reference into the controlplane's own
// environment. The console never sees the plaintext, so it labels the marker.
// The short word carries the meaning on its own: an ENC[...] ciphertext is an
// unreadable blob, and an operator scanning the card should not have to decode
// it (or hover) to see that the key is sealed rather than mangled.
//
// `unreadable` is here too, and it is not a marker the controlplane resolves -
// it is the console admitting it was sent something that is not text. It shares
// the row's shape because the operator's question is the same one ("why is this
// key not a value?") and it earns the warning tint because, unlike the other
// three, it means something upstream is wrong.
const MARKER: Record<
  Exclude<ValueKind, 'literal'>,
  { icon: typeof Lock; short: string; label: string; variant: 'secondary' | 'warning' }
> = {
  sealed: {
    icon: Lock,
    short: 'sealed',
    label: 'sealed secret, opened by the controlplane at dispatch',
    variant: 'secondary',
  },
  env: {
    icon: Terminal,
    short: 'from env',
    label: "read from the controlplane's environment at dispatch",
    variant: 'secondary',
  },
  file: {
    icon: FileKey,
    short: 'from file',
    label: "read from the controlplane's filesystem at dispatch",
    variant: 'secondary',
  },
  unreadable: {
    icon: AlertTriangle,
    short: 'not text',
    label: 'the controlplane sent this key as json rather than as text; a value is always a string',
    variant: 'warning',
  },
}

// The one line under a key that says who decides it. With the fleet's facts in
// hand this is a fact, not a caveat: a clash only matters on agents both sets
// match, so a set that shares no agent is called out as harmless.
//
// Nothing beats this set here. Say so only when something else declares the
// key, so the row stays quiet when there is nothing to know.
function clashNote(clashes: KeyClash[], known: boolean): ReactNode {
  const beaten = clashes.filter((clash) => clash.wins && (clash.agents.length > 0 || !known))
  const winner = beaten[0]

  // The qualifying halves inherit the note's muted colour rather than the /70
  // step below it they used to carry: muted-foreground is already the floor
  // that clears 4.5:1 at this size, and a step under it is grey text an
  // operator has to squint at for the one fact (which agents) that matters.
  if (winner) {
    return (
      <>
        <span className="text-foreground/70">overridden by</span> <ClashLink clash={winner} />
        {known ? (
          <span>on {summariseAgents(winner.agents)}</span>
        ) : (
          <span>where both match an agent</span>
        )}
        {winner.tie && <span>(same priority, decided by name)</span>}
      </>
    )
  }

  const overlapping = clashes.filter((clash) => clash.agents.length > 0)
  if (overlapping.length > 0) {
    return (
      <>
        wins over <ClashLink clash={overlapping[0]} />
        <span>on {summariseAgents(overlapping[0].agents)}</span>
      </>
    )
  }

  if (!known) return null

  return (
    <>
      also declared by <ClashLink clash={clashes[0]} />
      <span>(no agent matches both, so neither overrides the other)</span>
    </>
  )
}

function ClashLink({ clash }: { clash: KeyClash }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {/* prose-link, the named utility for a link inside a sentence, which
          is what this note is; focus-ring because a bare underline link had
          no visible focus at all beyond the browser's outline reset. */}
      <Link
        to="/values/$valueId"
        params={{ valueId: clash.other.id }}
        className="prose-link focus-ring break-words rounded-sm"
      >
        {clash.other.name}
      </Link>
      <span className="tabular-nums">priority {clash.other.priority}</span>
    </span>
  )
}

// What stands where the value would be, and the most load-bearing component on
// this page.
//
// Four different facts land here and they used to render as two. A sealed
// value's ciphertext was printed in full beside its badge; an empty string
// rendered as an empty `<code>`, which reads as "this key has no value" whether
// that is true or not. So:
//
//   - sealed: a sentence, and nothing else. The ciphertext is not printed,
//     hidden, collapsed, tucked into a `title` or a `data-` attribute, or put in
//     a tooltip - `entriesOf` does not hand it over in the first place, so there
//     is nothing here to leak. "Hidden with CSS" would not be hidden: it is in
//     the page source, in the accessibility tree, in every screenshot tool and
//     in a copy-all.
//   - an empty literal: the words, so it cannot be confused with the above or
//     with a value that failed to render.
//   - a value whose formatting matters: a pane that keeps the newlines, caps its
//     own height and scrolls inside itself.
//   - anything else: one line, breaking anywhere, because a 400-character
//     base64 blob has nowhere to break.
function ValueText({ entry }: { entry: ValueEntry }) {
  if (entry.kind === 'sealed')
    return (
      // The mask is the half a sighted operator reads at a glance: a row of
      // bullets on a muted chip is the shape every password field taught them
      // means "redacted", where the sentence alone sat in the same grey as an
      // empty string and a truncation note and had to be read to be told
      // apart. It is a fixed run of eight, aria-hidden and unselectable, so it
      // carries nothing of the value - not even its length - into the
      // accessibility tree, a copy-all or a screenshot; the sentence beside it
      // is what a screen reader hears.
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span
          aria-hidden
          className="shrink-0 select-none rounded-sm bg-muted px-1.5 font-mono text-ui tracking-widest text-muted-foreground"
        >
          ••••••••
        </span>
        <span className={cn(subtextClass, 'min-w-0')}>
          contents stay on the controlplane and are never sent to the console.
        </span>
      </span>
    )

  if (entry.text === '')
    return <span className="text-ui italic text-muted-foreground">empty string</span>

  if (entry.multiline)
    return (
      // tabIndex so the pane can be scrolled from the keyboard: a capped,
      // overflowing region that is not a tab stop is only reachable with a
      // pointer (WCAG 2.1.1), the same reason CodeBlock carries one.
      //
      // max-h-96 is a scale step rather than a max-h-[Nrem] literal, and the
      // scroll is on the pane: a document-length value with the cap on the page
      // instead is a detail page an operator has to scroll past to reach the
      // aside.
      <pre
        tabIndex={0}
        aria-label={`${entry.key} value`}
        className="focus-ring-inset max-h-96 min-w-0 grow overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 px-2 py-1.5 text-ui"
      >
        <code>{entry.text}</code>
      </pre>
    )

  // break-words, not break-all, and the difference was visible in the render.
  // A single-line value is usually a structured one - a URL, a path, an
  // `env://` reference - and break-all splits it at whatever character lands on
  // the boundary, so `file:///var/lib/node_exporter/textfile_collector` came
  // out as a column of two-character fragments ~50 lines tall. break-words
  // leaves a token whole and breaks it only where it would otherwise overflow,
  // which is still the right answer for the other shape this branch takes: a
  // 400-character base64 blob has no break opportunity at all, so "only where
  // it would overflow" is every line.
  return <code className="min-w-0 break-words font-mono text-ui">{entry.text}</code>
}

// One key/value pair. The key column is shared across every row (a subgrid), so
// keys and values line up into two readable columns however long the values are.
//
// memo because the page re-renders on every 10s fleet poll and a set can lay out
// ENTRY_RENDER_LIMIT of these. `entry` comes out of a memo keyed on the set and
// `copyText` is a string, so the rows whose key nothing else declares (`clashes`
// undefined - most of them) skip the poll entirely, and only the clashing rows,
// whose agents may really have moved, render again.
const DataRow = memo(function DataRow({
  entry,
  copyText,
  clashes,
  known,
  first,
}: {
  entry: ValueEntry
  // The uncapped value, for the clipboard, or null when there is nothing this
  // page may hand over - a sealed key. See values.ts/fullText: the decision is
  // made where the cap is lifted rather than in this component's JSX, which is
  // what keeps it out of the seven branches below.
  copyText: string | null
  clashes?: KeyClash[]
  known: boolean
  first: boolean
}) {
  const marker = entry.kind === 'literal' ? undefined : MARKER[entry.kind]
  const note = clashes ? clashNote(clashes, known) : null

  return (
    <div
      className={cn(
        'col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5 transition-colors hover:bg-muted/20',
        !first && 'border-t border-border',
      )}
    >
      <dt className="min-w-0">
        {/* break-all is deliberate here, and it is the one place in this
            feature that wants it. The key column is a grid track capped with
            fit-content (see the dl below), not a column whose width auto table
            layout decides, so collapsing min-content to one character cannot
            starve a sibling - it is what lets the cap actually bind. An
            underscore-joined identifier has no break opportunity a browser
            honours, so break-words would leave min-content at the full 60
            characters, fit-content() would clamp to that floor, and the key
            column would go back to taking three quarters of the card. */}
        <code className={cn(subtextClass, 'break-all')}>{entry.key}</code>
      </dt>
      <dd className="min-w-0">
        {/* flex-wrap, because the marker badge and the value were competing for
            one line: the badge is shrink-0, so in the render `not text` took
            the width it wanted and left the value two characters wide, spelling
            `null` down the cell as "nul" / "l". Wrapped, a marked value drops to
            its own line and reads at the column's full width. */}
        <div className="flex flex-wrap items-baseline gap-2">
          {marker && (
            // HintTooltip rather than a `Badge tabIndex={0}` inside a bare
            // Tooltip: a focusable span has no role, so the tab stop announced
            // the word "sealed" and nothing about what it meant, and the
            // explanation disappeared entirely for anyone who has turned
            // tooltips off. HintTooltip's trigger is a real button and it
            // renders the hint sr-only as well.
            <HintTooltip underline={false} hint={marker.label} className="shrink-0">
              <Badge variant={marker.variant} className="font-normal">
                <marker.icon aria-hidden />
                {marker.short}
              </Badge>
            </HintTooltip>
          )}
          <ValueText entry={entry} />
          {/* No copy affordance on a sealed key. There is nothing to copy - the
              console holds no plaintext - and a button that copied the
              ciphertext would put the one string the product promises never to
              hand out onto the clipboard, one keystroke from a pull request. */}
          {copyText !== null && (
            // `relative before:-inset-1.5` is the hit target, the same trick
            // ui/button's icon-xs uses: a 12px glyph in 2px of padding painted
            // a 16px box, under the 24px floor for a pointer target, and
            // growing the padding would have pushed every value a few pixels
            // left. The pseudo-element is invisible and moves nothing.
            <button
              type="button"
              onClick={() => copyToClipboard(copyText, `${entry.key} copied`)}
              aria-label={`copy ${entry.key}`}
              className="focus-ring relative ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors before:absolute before:-inset-1.5 hover:text-foreground focus-visible:text-foreground"
            >
              <Copy aria-hidden className="size-3" />
            </button>
          )}
        </div>

        {/* What the page is not showing, said rather than silently dropped: a
            cell that stops mid-value with no note is a value an operator reads
            as complete. */}
        {entry.truncated && (
          <p className={cn(subtextClass, 'mt-1')}>
            showing the first {VALUE_RENDER_LIMIT.toLocaleString()} of{' '}
            <span className="tabular-nums">{entry.length.toLocaleString()}</span> characters.
          </p>
        )}

        {note && (
          <p className={cn(subtextClass, 'mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5')}>
            {note}
          </p>
        )}
      </dd>
    </div>
  )
})

// This value set's own place in the configuration model: the facts that select
// it, the set, the keys it contributes, and the agents those keys land on. The
// same chain the values list draws generically, with this set's numbers in it.
function stages(value: Value, keys: number, matched: number, known: boolean): FlowStage[] {
  return [
    // The selector is the hint, not the label, and the render is what decided
    // it: Flow's label is `whitespace-nowrap` on purpose (those are the four
    // short nouns the console wrote, and components/Flow.tsx says a label that
    // cannot be read is worse than a chain that takes two lines). A selector
    // summary is data - three facts joined into 110 characters here - so as a
    // label it took the chip out to the full width of the panel and pushed the
    // "facts" hint past the chip's own right border and outside the panel's
    // padding, with the trailing `s` painting over the page container's edge.
    // The hint slot is `break-words`, so the same string wraps inside the chip
    // instead. Not truncated: this is the one line that says which agents the
    // set reaches, and the page header above already states it in full.
    { label: 'agent facts', hint: selectorSummary(value.selector), icon: Server },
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

// Which agents these keys land on, as three readings rather than one.
//
// All three used to be a DetailEmpty - the same quiet card with a different
// sentence - so "the fleet has not arrived yet", "the fleet could not be
// loaded" and "this selector matches nothing" were one shape. Only the last of
// those is an empty state: the first is a pending read, which gets a
// placeholder in the shape of the list it stands in for, and the second is a
// failed one, which gets the shared EmptyState's error tone so it cannot be
// mistaken for a set that reaches no machine.
function AppliesTo({
  matched,
  known,
  failed,
}: {
  matched: Agent[]
  known: boolean
  failed: boolean
}) {
  if (failed)
    return (
      <PanelError
        icon={ServerOff}
        title="fleet unavailable"
        hint="the request to the controlplane failed, so which agents these keys land on is unknown."
      />
    )

  if (!known) return <PanelSkeleton label="the fleet" rows={3} />

  if (matched.length === 0)
    return (
      <DetailEmpty>
        no agent matches this selector, so none of these keys reach a machine today.
      </DetailEmpty>
    )

  // A Card + ul rather than DetailCard, which is what this was: DetailCard
  // wraps its children in a `dl`, and an `<a>` is not permitted as a child of
  // one, so the panel was invalid markup with no list semantics. The profile
  // and module pages had already made this move for the same rows.
  //
  // break-words rather than truncate on the name, as on the profile page: a
  // hostname is the only thing identifying the row, and a clipped one had no
  // tooltip and no second copy anywhere on the page.
  return (
    <Card className="gap-0 p-0">
      <ul className="divide-y divide-border">
        {matched.map((agent) => (
          <li key={agent.id}>
            <Link
              to="/agents/$agentId"
              params={{ agentId: agent.id }}
              className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
            >
              <span className="min-w-0 break-words font-medium">{agent.name}</span>
              <ChevronRight
                aria-hidden
                className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  )
}

// The copy affordance for the whole set, and the reason it goes through
// dataAsJson: `JSON.stringify(value.data)` put every sealed ciphertext on the
// clipboard. The toast names the redaction, because a silent one is its own
// trap - the operator pastes it into a pull request believing it is the set.
function CopyAsJson({ value }: { value: Value }) {
  function copy() {
    const { json, sealed } = dataAsJson(value)
    if (json === null) {
      toast.error('this value set could not be read as json')
      return
    }
    copyToClipboard(
      json,
      sealed === 0
        ? 'data copied as json'
        : `data copied as json; ${sealed} sealed ${sealed === 1 ? 'value' : 'values'} redacted`,
    )
  }

  return (
    // The icon is the same Copy glyph the per-key buttons use, so the two
    // affordances on this card read as one family; the words stay because
    // "copy" alone would not say that sealed keys come out redacted as json.
    <button
      type="button"
      onClick={copy}
      className={cn(
        subtextClass,
        'focus-ring inline-flex items-center gap-1.5 rounded-sm underline-offset-4 hover:text-foreground hover:underline',
      )}
    >
      <Copy aria-hidden className="size-3 shrink-0" />
      copy as json
    </button>
  )
}

function ValueDetail({
  value,
  entries,
  clashes,
  matched,
  agents,
  known,
  fleetFailed,
}: {
  value: Value
  // Handed in rather than recomputed: the page above already needs them for its
  // meta line, and entriesOf sorts, so computing it twice is the one cost here
  // that grows faster than the number of keys. The same goes for `matched`,
  // which this page used to work out once here and once again for the meta
  // line, each a pass of the selector over the whole fleet.
  entries: ValueEntry[]
  clashes: Map<string, KeyClash[]>
  matched: Agent[]
  agents: Agent[]
  known: boolean
  // The fleet fetch failed rather than merely not having landed yet: "loading…"
  // would leave an operator waiting on a request that is never coming back.
  fleetFailed: boolean
}) {
  const shown = entries.slice(0, ENTRY_RENDER_LIMIT)

  return (
    <div className="space-y-6">
      <FlowPanel
        // The chain is the one place a picture carries the information, so it
        // needs a name: without it the list announces as "list, 4 items", and
        // this panel has no heading above it to lean on.
        label="a value set reaches the agents its selector matches, as value.<key>"
        stages={stages(value, entries.length, matched.length, known)}
      >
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
                  <span className={cn(subtextClass, 'tabular-nums')}>
                    {matched.length} of {agents.length}
                  </span>
                )
              }
            >
              <AppliesTo matched={matched} known={known} failed={fleetFailed} />
            </DetailSection>

            <p className={subtextClass}>
              created <DateTooltip date={value.created_at} /> &middot; updated{' '}
              <DateTooltip date={value.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="data" action={entries.length > 0 && <CopyAsJson value={value} />}>
          {entries.length === 0 ? (
            <DetailEmpty>this value set carries no keys.</DetailEmpty>
          ) : (
            <Card className="gap-0 p-0">
              {/* fit-content(40%) on the key track rather than `auto`, which
                  is what this was. `auto` as a track maximum is max-content, so
                  the widest key in the set decided the column: with a
                  60-character key the render gave the keys three quarters of
                  the card and left the values ~190px on a desktop width, and at
                  a 560px container the value column was about 20px wide - a URL
                  came out one character per line, ~50 lines tall, for a row
                  half a screen high. fit-content() keeps the nice property that
                  a set of short keys still gets a narrow column, while capping
                  what a long one can take.

                  A percentage rather than a length because this grid sits in
                  the wide column of DetailColumns, so its width is a share of
                  the page rather than a fixed number, and a 16rem cap that
                  reads well at 1280px is half the card on a laptop. */}
              <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)]">
                {shown.map((entry, i) => (
                  <DataRow
                    key={entry.key}
                    entry={entry}
                    copyText={fullText(value, entry.key)}
                    clashes={clashes.get(entry.key)}
                    known={known}
                    first={i === 0}
                  />
                ))}
                {/* A div rather than a bare <p>: a dl takes dt, dd and div, and
                    nothing else. */}
                {entries.length > shown.length && (
                  <div className="col-span-full border-t border-border px-4 py-2.5">
                    <p className={subtextClass}>
                      showing <span className="tabular-nums">{shown.length.toLocaleString()}</span>{' '}
                      of <span className="tabular-nums">{entries.length.toLocaleString()}</span>{' '}
                      keys. copy as json for the whole set.
                    </p>
                  </div>
                )}
              </dl>
            </Card>
          )}
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

// The fleet's facts turn "these two sets share a key" into "this key is
// overridden on this agent"; until they load, the wording stays conditional.
//
// A failed fetch is not a deleted value set: "not found" would send the
// operator hunting through the git source for a change nobody made. That order
// is DetailStates' now rather than this page's - it was re-typed here, with the
// error branch rendering a hand-built Card that neither read as the console's
// error panel nor named the controlplane the way DetailError does, and with the
// loading branch swapping the whole page for a DetailSkeleton, which takes the
// back link with it and leaves an operator watching a slow controlplane with
// nowhere to go.
//
// Only the values query drives those three readings. The fleet is a second
// query and its failure is reported inside the one panel that depends on it
// (see AppliesTo): a value set is still worth reading with the fleet down, so
// blowing the page away over it would hide the config to report the weather.
export function View() {
  const { valueId } = useParams({ strict: false })
  const { data: values, isPending, isError } = useQuery(valuesQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())

  return (
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={values?.find((v) => v.id === valueId)}
      subject="value"
      backTo="/values"
      backLabel="values"
    >
      {(value) => (
        <ValueBody
          value={value}
          all={values ?? NO_VALUES}
          agents={agents ?? NO_AGENTS}
          fleetKnown={fleetKnown}
          fleetFailed={fleetFailed}
        />
      )}
    </DetailStates>
  )
}

// Stable empty lists, so a missing fleet does not hand the memos below a fresh
// `[]` identity on every render and defeat them.
const NO_VALUES: Value[] = []
const NO_AGENTS: Agent[] = []

// The loaded page, as a component of its own rather than inline in DetailStates'
// render function, so that it can hold hooks: the derivations here were redone
// on every render of the page, and the page renders on every 10s fleet poll.
//
// Split on what each one reads. `entries` and the two counts read only the set,
// which does not poll, so they are worked out once per set - entriesOf sorts and
// slices every value, the one cost on this page that grows with the set's size.
// `matched` and `clashes` read the fleet and are redone when it changes, where
// they used to be three selector passes and one clash walk per render.
function ValueBody({
  value,
  all,
  agents,
  fleetKnown,
  fleetFailed,
}: {
  value: Value
  all: Value[]
  agents: Agent[]
  fleetKnown: boolean
  fleetFailed: boolean
}) {
  const { entries, sealed, dispatched } = useMemo(() => {
    const entries = entriesOf(value)
    let sealed = 0
    let dispatched = 0
    for (const entry of entries) {
      if (entry.kind === 'sealed') sealed++
      else if (entry.kind === 'env' || entry.kind === 'file') dispatched++
    }
    return { entries, sealed, dispatched }
  }, [value])

  // No ClashIndex here, deliberately: the index answers "does that set match
  // this agent" by running that set's selector over the whole fleet, which pays
  // off on the list (every set needs its matches anyway) and is pure waste for
  // one set, where clashesFor only has to test the other sets against the
  // agents this one already matches.
  const matched = useMemo(() => matchedAgents(value, agents), [value, agents])
  const clashes = useMemo(() => clashesFor(value, all, agents), [value, all, agents])

  return (
    <DetailPage
      backTo="/values"
      backLabel="values"
      subject="value"
      title={value.name}
      badges={<Badge variant="secondary">priority {value.priority}</Badge>}
      meta={[
        // A selector can name several facts, so it has to be allowed to
        // break rather than push the meta line off a narrow screen -
        // but on word boundaries. break-all, which is what this was,
        // split `konfig-edge-dynamic-configuration-reloader-sa` across
        // two lines as `...configurati` / `on-reloader-sa` while there
        // was a comma and a space to wrap at a few characters earlier, so
        // the one part of the line an operator has to read exactly was
        // the part rendered wrong.
        <code className="break-words text-ui">{selectorSummary(value.selector)}</code>,
        `${entries.length} key${entries.length === 1 ? '' : 's'}`,
        // Sealed keys are counted here rather than folded into the
        // markers total: "3 resolved at dispatch" is the mechanism, but
        // "2 sealed" is the fact an operator has to know before pasting
        // anything off this page anywhere.
        sealed > 0 && (
          <>
            <Lock aria-hidden className="size-3 shrink-0" />
            <span className="tabular-nums">{sealed} sealed</span>
          </>
        ),
        dispatched > 0 && `${dispatched} resolved at dispatch`,
        fleetKnown && `${matched.length} agent${matched.length === 1 ? '' : 's'}`,
        <>
          updated <DateTooltip date={value.updated_at} />
        </>,
      ]}
    >
      <ValueDetail
        value={value}
        entries={entries}
        clashes={clashes}
        matched={matched}
        agents={agents}
        known={fleetKnown}
        fleetFailed={fleetFailed}
      />
    </DetailPage>
  )
}
