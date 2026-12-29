import { useCallback, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  MemoryStick,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import type { ConvergeSummary } from '@/lib/api/types'
import { convergeSummaryQuery } from '@/features/agents/queries'
import { agentProfilesQuery } from '@/features/profiles/queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ConvergeCounts } from '@/features/agents/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
import { DetailCard, DetailEmpty, DetailSection } from '@/components/Detail'
import { PatchBadge } from '@/features/patch/components/PatchBadge'
import { usePatchFeature } from '@/features/patch/enabled'
import { rowState, toRow as toPatchRow } from '@/features/patch/posture'
import { Stat, StatBand } from '@/components/Stat'
import { StatusBadge } from '@/components/StatusBadge'
import { useAgent, useAgentId } from './agent'

// The built-in facts the agent always reports. hostname/ip read as identity; the
// rest describe the host's system. Everything else an agent sends is
// operator-defined and grouped under "custom facts".
const IDENTITY_FACTS = ['hostname', 'ip']
const SYSTEM_FACTS = [
  'os',
  'arch',
  'cpus',
  'memory',
  'kernel',
  'distro',
  'distro_version',
  'package_manager',
  'init',
  'pending_updates',
  'security_updates',
  'reboot_required',
]
const BUILT_IN_FACTS = new Set([...IDENTITY_FACTS, ...SYSTEM_FACTS])

// The fact cards below lay their rows out on one shared key column instead of
// letting each row split itself, and that is worth the two components it costs.
//
// DetailRow is `flex items-baseline justify-between` with `min-w-0` on both the
// `dt` and the `dd`, so the two shrink in proportion to their content widths -
// and a 100-character kernel string is twenty times the width of the word
// "kernel", so it takes ~95% of the shrink budget with it. Rendered, that put
// the key column under one character wide: the desktop page chopped "kernel" to
// "ker/nel", "ip address" to "ip/addres/s" and all eight custom fact keys
// mid-word, and squeezed to 560 the system card spelled "kernel" vertically,
// one letter to a line. Both halves of a fact row are somebody else's data - an
// operator's own fact keys as much as the values the host reported - so neither
// can be handed the whole budget.
//
// A subgrid over a shared key track is the console's existing answer to exactly
// this; see the parameter contract in features/modules/views/Detail.tsx and
// `--grid-template-columns-kv` in index.css. The key track takes its content
// width while there is room for it and both columns wrap when there is not.
//
// The literal rather than `grid-cols-kv` itself, for the `7rem` floor on the
// value track: bare `minmax(0,1fr)` gives a track whose minimum is zero, so a
// 30-character fact key claims its full max-content and leaves the value ~50px
// in a narrow card - the same starvation as before, pointed the other way. With
// the floor the two columns give ground together.
const FACT_COLUMNS = 'grid grid-cols-[minmax(0,auto)_minmax(7rem,1fr)]'

// One row of a fact card. Deliberately the same `dt`/`dd` pair, baseline
// alignment, padding and right-aligned value as DetailRow, so these cards read
// as the same instrument as every other detail card in the console - the layout
// is all that differs.
//
// The divider is a `:not(:first-child)` border rather than the row index the
// modules page passes, because half the rows here are conditional on a fact
// being present: an index would have to be threaded through the filtering, and
// the first row on an agent reporting no hostname is whichever row came next.
function FactRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5 text-sm not-first:border-t not-first:border-border">
      <dt className="min-w-0 break-words text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  )
}

// A fact value: monospaced, and free to wrap.
//
// `break-words`, not the `break-all` every one of these carried. break-all sets
// the min-content width of the value to a single character, which is §3's third
// root cause, and it breaks at an arbitrary character rather than at a real
// opportunity - so the render showed "35d-daily/12w-weekly/24m-monthl|y",
// "...v2.0.1-20260|814" and a sha split as "...4152ae|8f9". These values are
// structured identifiers (a dotted hostname, a comma-separated address list, a
// url, an email, a kernel release) and one opaque token, the commit sha; §4
// gives the first group `break-words` and the second `break-words` plus a width
// cap, which the value track above is.
function FactValue({ children }: { children: ReactNode }) {
  return <span className="break-words font-mono text-ui">{children}</span>
}

// View is one agent's overview page.
//
// Patch posture is read through the patch feature's own reading of the facts, so
// this page and the patch page cannot disagree about what the same host is
// waiting on. A failed summary fetch must not fall through to "not converged":
// that is a real fleet state, and an operator would go hunting drift on the host
// instead of an unreachable controlplane.
//
// System facts are resolved to friendly labels and combined where it reads
// better, as os/arch and distro with version are, and only the ones the agent
// actually reported are shown. cpus and memory appear in the glance band above,
// so the rest of the list describes the OS.
// Anything the agent reported that is not a built-in fact is operator-defined.
export function View() {
  const agentId = useAgentId()
  const { data: agent } = useAgent()
  // isPending rather than v5's isLoading on both reads below. isLoading is
  // `isPending && isFetching`, so a first load the browser has paused (offline)
  // or one waiting out a retry backoff reports as not-loading with no data, and
  // each of these panels then renders the reading it keeps for "loaded, and
  // there is nothing": "no profiles apply to this agent" and "not converged".
  // Both are claims about the fleet, and a request that has not been sent is
  // not evidence for either.
  const {
    data: profiles,
    isPending: profilesPending,
    isError: profilesFailed,
    isFetching: profilesFetching,
    refetch: refetchProfiles,
  } = useQuery(agentProfilesQuery(agentId))
  // The roll-up is selected down to this host's entry, for the reason Layout
  // gives for its pill: the map is the whole fleet's and polls every ten
  // seconds, so its identity moves whenever any host converges, and this tab
  // re-rendered for each of them. Structural sharing keeps an unchanged entry
  // the same object across polls, so the selected value is stable until this
  // host's own counts move. Pending and error still come off the query itself,
  // so an absent entry and an absent answer stay two readings.
  const selectSummary = useCallback(
    (all: Record<string, ConvergeSummary>) => all[agentId],
    [agentId],
  )
  const {
    data: summary,
    isPending: summariesPending,
    isError: summariesFailed,
  } = useQuery({ ...convergeSummaryQuery(), select: selectSummary })
  const { enabled: patchEnabled } = usePatchFeature()
  // Not a loading branch: the layout renders this tab only once its own read of
  // the same cached query has resolved to an agent, so this is the type
  // narrowing that makes `agent` non-null below and nothing more. Rendering a
  // skeleton or an error here would be a second opinion on a question the shell
  // has already answered, and the two would disagree for a frame on every
  // eviction.
  if (!agent) return null

  const facts = agent.facts ?? {}

  const patchRow = toPatchRow(agent)
  const posture = rowState(patchRow)
  const patchReadings = [
    patchRow.pending === null ? null : `${patchRow.pending} pending`,
    patchRow.security ? `${patchRow.security} security` : null,
    patchRow.rebootRequired ? 'reboot required' : null,
  ].filter((reading): reading is string => reading !== null)
  // One nowrap span per reading rather than the single joined string this was,
  // and the desktop render is what asked for it (§8.2). A band cell is
  // `minmax(160px,1fr)`, so on the six-cell band a typical host draws this line
  // gets ~160px, which is within a pixel or two of "9 pending · 2 security" -
  // and as one string WebKit took the last break that fitted, which was the
  // space after the "2". The cell read "9 pending · 2" over "security": a count
  // on one line and the thing it counts on the next, when the separator four
  // characters to its left was the break that belonged. A/B'd rather than
  // reasoned about - the joined string and this were rendered side by side at
  // the same width, and with the readings made atomic the same cell fits on one
  // line. The separator stays *outside* the spans, so where a bigger count does
  // overflow the line gives way there and each reading still arrives whole.
  //
  // The three readings are still one sentence for assistive tech: spans carry no
  // semantics and the separator is real text, so this is the same string read
  // aloud.
  //
  // `undefined` rather than an empty array when no reading applies: `Stat`
  // guards its sub line with `sub && …`, and `[]` is truthy - it would draw an
  // empty `mt-1` paragraph under the badge.
  const patchSummary = patchReadings.length
    ? patchReadings.map((reading, i) => (
        <span key={reading}>
          {i > 0 ? ' · ' : ''}
          <span className="whitespace-nowrap">{reading}</span>
        </span>
      ))
    : undefined

  const osArch = facts.os && facts.arch ? `${facts.os}/${facts.arch}` : facts.os || facts.arch
  const distro = facts.distro_version ? `${facts.distro} ${facts.distro_version}` : facts.distro
  const present = (fact: {
    label: string
    value?: string
  }): fact is { label: string; value: string } => Boolean(fact.value)

  const systemFacts = [
    { label: 'os / arch', value: osArch },
    { label: 'distro', value: distro },
    { label: 'kernel', value: facts.kernel },
    { label: 'init system', value: facts.init },
    { label: 'package manager', value: facts.package_manager },
  ].filter(present)

  const customFacts = Object.entries(facts)
    .filter(([key]) => !BUILT_IN_FACTS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => ({ label, value }))

  return (
    <div className="space-y-6">
      {/* Glance band: liveness, convergence, and capacity. StatBand is the card
          outline around a hairline grid (gap-px over bg-border) that makes the
          cells read as one instrument panel rather than floating tiles; this page
          had re-typed it inline only to pass its own column track, which is what
          `cols` is for. A wrapping flex row rather than an
          auto-fit grid, so the row fills cleanly whether memory (linux-only) is
          present or not: an auto-fit grid left the odd fifth tile alone on a
          phone with a bare hairline-coloured cell beside it, where a growing
          flex item takes the whole last row. [&>*]:h-auto because Stat carries
          h-full for the grid bands, and a percentage height in a flex row stops
          the tile stretching to its line - with the patch tile's extra line,
          the shorter tiles left the hairline colour showing beneath them. */}
      <StatBand cols="flex flex-wrap [&>*]:h-auto [&>*]:flex-[1_1_160px]">
        <Stat
          size="compact"
          label="status"
          value={<StatusBadge status={agent.status} />}
          icon={<Activity aria-hidden className="size-4" />}
        />
        {facts.cpus && (
          <Stat
            size="compact"
            label="cpus"
            value={facts.cpus}
            icon={<Cpu aria-hidden className="size-4" />}
          />
        )}
        {facts.memory && (
          <Stat
            size="compact"
            label="memory"
            value={facts.memory}
            icon={<MemoryStick aria-hidden className="size-4" />}
          />
        )}
        <Stat
          size="compact"
          label="last seen"
          value={<DateTooltip date={agent.last_seen} />}
          icon={<Clock aria-hidden className="size-4" />}
        />
        {/* Three readings this cell has to keep apart, and ConvergeCounts can
            only give one of them: handed no summary it says "not converged",
            which is a statement about the fleet - the controlplane holds no
            converge for this host - and the one thing on this band worth
            chasing. A summary is also absent while the read is in flight and
            when it failed, so both of those said "not converged" too, and an
            unreachable controlplane sent an operator hunting a converge that
            had run fine.
            Stat's own loading/error slots rather than a third sentence typed
            into `value`: they are the treatments the rest of the console uses
            for the same two states (a skeleton at the value's line height, then
            an em dash carrying "unavailable" for assistive tech), and `value`
            is truncated to one line, which "convergence unavailable" did not
            fit. */}
        <Stat
          size="compact"
          label="converge"
          value={<ConvergeCounts summary={summary} />}
          loading={summariesPending}
          error={summariesFailed}
          icon={<RefreshCw aria-hidden className="size-4" />}
        />
        {/* Patch posture beside liveness and convergence, because it answers
              the same kind of question about this host - and only when the host
              has actually said something, since a cell reading "up to date" for
              an agent that never reported would be the console vouching for it.
              Behind the feature's own switch too: the facts arrive whether or not
              the deployment opted in, and a cell about patching on a console with
              no patch page is an offer it cannot keep (see
              @/features/patch/enabled). */}
        {patchEnabled && posture !== 'unknown' && (
          <Stat
            size="compact"
            label="patch"
            value={<PatchBadge row={patchRow} />}
            icon={<ShieldAlert aria-hidden className="size-4" />}
            sub={patchSummary}
            alert={posture === 'security'}
          />
        )}
      </StatBand>

      {/* Who this agent is, and what configuration applies to it. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <DetailSection label="identity">
          <DetailCard listClassName={FACT_COLUMNS}>
            <FactRow label="agent id">
              <button
                type="button"
                onClick={() => copyToClipboard(agent.id, 'agent id copied')}
                className="focus-ring inline-flex max-w-full items-center gap-1.5 rounded-sm text-muted-foreground hover:text-foreground"
              >
                <code className="break-words text-ui">{agent.id}</code>
                <Copy aria-hidden className="size-3 shrink-0" />
                {/* The id is the button's only visible content and the icon is
                    hidden, so its accessible name was a bare uuid: a screen
                    reader announced thirty-six characters of hex and no verb.
                    Spelled out here rather than in a native `title`, which is
                    mouse-only and bypasses the tooltip preference. */}
                <span className="sr-only">copy agent id</span>
              </button>
            </FactRow>
            {facts.hostname && (
              <FactRow label="hostname">
                <FactValue>{facts.hostname}</FactValue>
              </FactRow>
            )}
            {/* An agent can report several addresses as one comma-separated fact,
                  so this value has to be free to wrap rather than widen the card. */}
            {facts.ip && (
              <FactRow label="ip address">
                <FactValue>{facts.ip}</FactValue>
              </FactRow>
            )}
          </DetailCard>
        </DetailSection>

        {/* A plain Card, not a DetailCard: this section is a list of links, and
            DetailCard's `dl` only admits dt/dd (and the div DetailRow wraps
            them in). A skeleton div, a paragraph and a column of anchors were
            being dropped straight into that `dl`, so the one element that
            carries the label/value pairing was full of children it cannot
            describe. The convergence row that used to head it is gone with it:
            the glance band states convergence two hundred pixels above, and the
            same number twice on one screen invites the reader to look for the
            difference between them. */}
        <DetailSection label="configuration">
          {/* aria-busy on the container whose content is being swapped, which is
              this card and not the placeholder inside it: it is what tells
              assistive tech that what it is reading here is not the final
              answer. */}
          <Card aria-busy={profilesPending} className="gap-0 divide-y divide-border p-0">
            {profilesPending ? (
              // The spacing utility moved onto the inner wrapper: sr-only takes
              // the status line out of flow but not out of the sibling margin
              // `space-y-2` hands it, so as a direct child it added 8px of air
              // above the placeholder that the real list does not have.
              <div className="px-4 py-3">
                {/* One announcement for the surface, not one per bar. The
                    skeletons are decoration and sit under aria-hidden, so a
                    screen reader hears "loading profiles" once instead of
                    reading out two grey rectangles - the pattern
                    components/TestReport.tsx and Detail.tsx's own placeholders
                    already use. */}
                <p role="status" className="sr-only">
                  loading profiles
                </p>
                <div aria-hidden className="space-y-2">
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-5 w-28" />
                </div>
              </div>
            ) : profilesFailed ? (
              // A retry in place, because nothing else on this tab re-asks: the
              // profile read does not poll, so the only other way back was a
              // reload of the whole page for one card's worth of data.
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                <p className="text-sm text-muted-foreground">
                  could not load the profiles for this agent; the request to the controlplane
                  failed.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void refetchProfiles()}
                  disabled={profilesFetching}
                  aria-busy={profilesFetching}
                >
                  {profilesFetching ? 'retrying…' : 'try again'}
                </Button>
              </div>
            ) : profiles && profiles.length > 0 ? (
              profiles.map((p) => (
                <Link
                  key={p.id}
                  to="/profiles/$profileId"
                  params={{ profileId: p.id }}
                  className="focus-ring-inset group flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                >
                  {/* break-words rather than `truncate`, and `grow` rather than
                      `flex-1`, on a row that may now wrap. The badge and the
                      chevron are both shrink-0, so a squeezed row spent every
                      pixel on them: the render showed a card holding "priority
                      120" and a chevron and no profile name at all, which is the
                      one thing on the row that says what it links to. Letting
                      the name wrap in place was not enough on its own - with
                      `flex-1` (basis 0%) the name's hypothetical size is zero, so
                      the three items never break onto a second line and the name
                      got 16px, i.e. one character per line. `grow` keeps its
                      basis at max-content, so the badge drops below instead and
                      the name gets the full row; at any width where all three fit
                      the layout is exactly as before. */}
                  <span className="min-w-0 grow break-words font-medium">{p.name}</span>
                  <Badge variant="secondary" className="shrink-0 font-normal tabular-nums">
                    priority {p.priority}
                  </Badge>
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                  />
                </Link>
              ))
            ) : (
              <div className="space-y-1 px-4 py-3">
                <p className="text-sm text-muted-foreground">no profiles apply to this agent.</p>
                <p className="text-ui text-muted-foreground">
                  an agent only receives profiles if it enrolled with its organisation&apos;s agent
                  token; a dev/global token leaves it outside any organisation.
                </p>
              </div>
            )}
          </Card>
        </DetailSection>
      </div>

      {/* The host's system and any operator-defined facts, side by side: both are
          read-outs of the same facts payload, so the pair reads as one band
          rather than two stacked sections, and neither is long enough to earn
          the full width on its own.

          Custom facts keep a designed empty state instead of unmounting, the way
          the system half already does. A section that disappears leaves the pair
          lopsided for the majority of agents that declare none, and the empty
          state is also the only place the overview says the feature exists. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <DetailSection label="system">
          {systemFacts.length > 0 ? (
            <DetailCard listClassName={FACT_COLUMNS}>
              {systemFacts.map((fact) => (
                <FactRow key={fact.label} label={fact.label}>
                  <FactValue>{fact.value}</FactValue>
                </FactRow>
              ))}
            </DetailCard>
          ) : (
            <DetailEmpty>no system facts reported yet.</DetailEmpty>
          )}
        </DetailSection>

        <DetailSection label="custom facts">
          {customFacts.length > 0 ? (
            <DetailCard listClassName={FACT_COLUMNS}>
              {customFacts.map((fact) => (
                <FactRow key={fact.label} label={fact.label}>
                  <FactValue>{fact.value}</FactValue>
                </FactRow>
              ))}
            </DetailCard>
          ) : (
            <DetailEmpty>no custom facts declared for this agent.</DetailEmpty>
          )}
        </DetailSection>
      </div>
    </div>
  )
}
