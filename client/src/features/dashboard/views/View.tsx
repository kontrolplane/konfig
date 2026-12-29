import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  CircleOff,
  GitCommitHorizontal,
  KeyRound,
  RefreshCw,
  Server,
} from 'lucide-react'
import { agentsQuery, latestStateTasksQuery } from '@/features/agents/queries'
import { BEHIND_CONFIG, isBehind, NOT_REPORTING } from '@/features/agents/agent-filter'
import { gitSourceQuery } from '@/features/files/queries'
import type { Agent, GitSource } from '@/lib/api/types'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState, ListBody, RowName } from '@/components/List'
import { DateTooltip } from '@/components/DateTooltip'
import { Stat, StatBand } from '@/components/Stat'
import { usePatchFeature } from '@/features/patch/enabled'
import { toRow as toPatchRow, totals as patchTotals } from '@/features/patch/posture'
import { StatusBadge } from '@/components/StatusBadge'
import { BuildSkewBanner } from '@/features/settings/components/BuildVersions'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { AlertBanner } from '../components/AlertBanner'
import { RecentRuns, Schedules } from '../components/AutomationPanels'
import { PieBreakdown } from '../components/Breakdown'
import { SectionCard } from '../components/SectionCard'
import { ConvergeHistory, EventsFeed } from '../components/StreamPanels'

// Tally items by a string key, returning rows sorted most-common first.
//
// Lives here rather than beside PieBreakdown because a module that exports both
// a component and a helper loses fast refresh, and the three breakdowns are its
// only caller.
function countBy<T>(items: T[], key: (item: T) => string): { key: string; count: number }[] {
  const counts = new Map<string, number>()

  for (const item of items) {
    const resolved = key(item)
    counts.set(resolved, (counts.get(resolved) ?? 0) + 1)
  }

  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
}

// name, os / arch, last seen, status.
const AGENT_COLUMNS = 4

// How many of the most recently seen agents the preview table holds, and the
// number of placeholder rows while it loads, so the card is the same height
// either way.
const PREVIEW = 8

// Everything the page derives from the fleet list alone, in one place so it can
// be memoised against the list as a whole.
//
// It used to be computed inline on every render: six filters, a sort, a map
// and three tallies over the whole fleet. The page re-renders on every poll of
// any of its three queries (the fleet, the latest converges and the git source,
// each on its own clock) and on every fetch-state change in between, so on a
// fleet of thousands that was tens of thousands of iterations - and a
// `new Date()` pair per sort comparison - repeated for answers that had not
// changed. React Query's structural sharing keeps `fleet.data` the same array
// until the controlplane actually reports something different, which is what
// makes the list a sound memo key.
//
// The breakdown rows also have to be stable for PieBreakdown's memo to mean
// anything: a fresh array each render re-renders three recharts trees.
function summarise(list: Agent[]) {
  let online = 0
  let offline = 0
  let unreachable = 0
  let reportingSha = 0
  for (const agent of list) {
    if (agent.status === 'online') online += 1
    else if (agent.status === 'offline') offline += 1
    else if (agent.status === 'unreachable') unreachable += 1
    if (agent.converged_sha) reportingSha += 1
  }

  // Each timestamp parsed once rather than twice per comparison; the sort is
  // still stable, so ties keep the controlplane's order as they did before.
  const recent = list
    .map((agent) => ({ agent, seen: +new Date(agent.last_seen) }))
    .sort((a, b) => b.seen - a.seen)
    .slice(0, PREVIEW)
    .map(({ agent }) => agent)

  return {
    online,
    offline,
    unreachable,
    reportingSha,
    // Only the banner reads these now. `anyReported` guarded a band of tiles
    // that would otherwise show a fleet-wide zero across hosts that had never
    // reported a posture; the banner needs no such guard, because it renders
    // only when the count is above zero and a host that has said nothing cannot
    // raise it.
    patch: patchTotals(list.map(toPatchRow)),
    byStatus: countBy(list, (agent) => agent.status),
    byOperatingSystem: countBy(list, (agent) => agent.facts?.os || 'unknown'),
    byArchitecture: countBy(list, (agent) => agent.facts?.arch || 'unknown'),
    recent,
  }
}

// The first-run sentence, said once for both places a fleet of zero can be
// reported, so the whole-page panel and the preview table cannot drift into two
// different instructions.
//
// It names how an agent actually joins - the organisation's agent token - rather
// than `make stack.up`, which is the repository's development stack: on a real
// install that is a command the operator does not have, on the one page every
// fresh organisation lands on first. The wording is the events page's, which
// already says this for its own empty feed.
const FIRST_RUN_HINT =
  'an agent joins this organisation by enrolling with its agent token, and appears here once it checks in.'

// A stable empty list for while the fleet read has not answered, so the memo
// below is not handed a new `[]` (and re-run) on every pending render.
const NO_AGENTS: Agent[] = []

// Every branch of the page (loading, unreachable, empty, populated) renders
// through here so the one h1 and the spacing below it never shift as the fleet
// data arrives.
function Page({ children }: { children: ReactNode }) {
  return (
    <div>
      <PageHeader title="dashboard" description="an overview of your agent fleet and its health." />
      {/* Renders nothing unless the console and the controlplane both named a
          version and the two disagree, which is what keeps it from becoming
          furniture on the page an operator sees most. */}
      <BuildSkewBanner />
      <div className="space-y-6">{children}</div>
    </div>
  )
}

// What the drift tile's caption says, which is where that tile's honesty lives:
// its number is only a fact when there is a synced commit to compare against
// and hosts that have reported one. Written out as a function because the five
// answers are five different reasons, and a nest of ternaries in the middle of
// the band hid which one an operator was actually reading.
function driftCaption(
  state: { isPending: boolean; isError: boolean; data?: GitSource | null },
  reporting: number,
  total: number,
): string | undefined {
  // No caption while the request is out: every sentence below is a claim, and
  // the tile is showing a skeleton rather than a number anyway.
  if (state.isPending) return undefined
  if (state.isError) return 'the git source could not be read'
  if (!state.data) return 'no git source configured'
  if (!state.data.last_sha) return 'no commit synced to compare against'
  if (reporting === 0) return 'no host has reported a commit'
  return `${reporting} of ${total} reporting a commit`
}

// View is the dashboard. Fleet convergence is keyed off each agent's latest
// converge (state) task.
// Patch posture is read from the facts these agents already carry rather than
// from a request of its own, and through the patch feature's own functions, so
// "security updates" means the same thing here as it does there. Every tile and
// banner below links to /patch, so they follow the feature's switch: a
// deployment that never turned it on has no page for them to lead to.
//
// A dead controlplane returns no agents, which is indistinguishable from an
// empty fleet, and "no agents yet" would send the operator off to check
// enrolment instead of the controlplane.
//
// The page is a roll-up of six independent reads, and that is the thing it kept
// getting wrong: it had one page-level pending branch, covering the fleet query
// alone, and five panels with an error reading but no pending one. So on a first
// load, and for as long as a slow controlplane took, the drift tile said 0, the
// converge failures tile said 0, the runs panel said "no runs yet", the
// schedules panel said "no schedules yet" and both stream panels said they were
// waiting - a healthy fleet, reported by a page that had not finished asking.
// Every panel now owns its own five states, and the page-wide skeleton is gone
// with them: one silhouette of six panels had to be maintained against their
// real heights (it was about a third of the loaded height, so the page grew by
// several screens under the operator's cursor), and it hid five panels that
// already had data whenever one read was slow.
export function View() {
  const fleet = useQuery(agentsQuery())
  const states = useQuery(latestStateTasksQuery())
  const source = useQuery(gitSourceQuery())
  const { enabled: patchEnabled } = usePatchFeature()

  const list = fleet.data ?? NO_AGENTS
  const total = list.length
  const {
    online,
    offline,
    unreachable,
    reportingSha,
    patch,
    byStatus,
    byOperatingSystem,
    byArchitecture,
    recent,
  } = useMemo(() => summarise(list), [list])

  const healthPct = total ? Math.round((online / total) * 100) : 0

  // Only the failures are counted now. converged, converging and never-converged
  // were three more tiles making a distribution the converge timeline already
  // draws over time and the agents table gives per host; this is the one an
  // operator has to do something about.
  //
  // The tile's own loading and error states are the half that was missing. This
  // query is not the fleet query - it polls separately and fails separately - so
  // an undefined `states.data` has two causes, and counting zero failures across
  // either of them said the fleet was converging cleanly on the evidence of no
  // evidence. Nothing is done to `convergeFailed` itself: a count over an empty
  // map is 0 whatever the reason, and it is the tile that has to decide whether
  // that 0 is a fact.
  //
  // Memoised on its two reads only, so the map over every agent's latest task is
  // rebuilt when either answer changes rather than on each of the page's renders.
  const convergeFailed = useMemo(() => {
    const stateByAgent = new Map((states.data ?? []).map((task) => [task.agent_id, task.status]))
    return list.filter((agent) => stateByAgent.get(agent.id) === 'failed').length
  }, [list, states.data])

  // Drift against the synced commit. Counted over the hosts that have reported
  // one at all, so the tile can say what its number covers: a fleet where half
  // the agents predate the column would otherwise show a confident 0.
  //
  // `isBehind` answers false for every agent when it has no source sha to
  // compare against, which is right for a filter and wrong for a count: a
  // request still in flight, a request that failed, a deployment with no git
  // source and a fleet that is genuinely current all arrived at the same 0.
  // Three of those four are "unknown", and the tile now says so.
  const sourceSha = source.data?.last_sha
  const behind = useMemo(
    () => list.filter((agent) => isBehind(agent, sourceSha)).length,
    [list, sourceSha],
  )
  const driftUnknown = source.isPending || source.isError || !sourceSha

  // `isSuccess`, not `!isPending && !isError`, and that is the whole branch
  // order of §1 in one condition: the first-run panel is only reachable from a
  // request that answered. It stays a whole-page state rather than one empty
  // panel among six, unlike the failure below, because a fleet of zero is a
  // known fact about the entire console - every other panel on this page reads
  // something an agent did - while a fleet read that failed says nothing about
  // whether a schedule could be listed.
  if (fleet.isSuccess && total === 0) {
    return (
      <Page>
        {/* The next action rides with the empty state rather than being left
            to the sidebar: an operator on a fresh install has nothing else on
            this page to do, and the token lives two levels down under access. */}
        <Card className="items-center gap-6 py-16">
          <EmptyState icon={Server} title="no agents yet" hint={FIRST_RUN_HINT} />
          <Button asChild variant="outline" size="sm">
            <Link to="/access/organisation">
              <KeyRound aria-hidden />
              get the agent token
            </Link>
          </Button>
        </Card>
      </Page>
    )
  }

  return (
    <Page>
      {offline + unreachable > 0 && (
        <AlertBanner
          headline={
            <>
              {offline + unreachable} of {total} {total === 1 ? 'agent' : 'agents'} not reporting
            </>
          }
          detail="offline or unreachable."
        />
      )}

      {/* Security only. Pending updates and a waiting reboot are on the patch
          page and in the band below; a banner for each would be three banners
          nobody reads, and the one that has to interrupt is the one with a known
          exploit behind it. */}
      {patchEnabled && patch.security > 0 && (
        <AlertBanner
          to="/patch"
          headline={
            <>
              {patch.security} of {total} {total === 1 ? 'agent has' : 'agents have'} security
              updates pending
            </>
          }
          detail={`${patch.securityPackages} waiting in total.`}
        />
      )}

      {convergeFailed > 0 && (
        <AlertBanner
          headline={
            <>
              {convergeFailed} of {total} {total === 1 ? 'agent' : 'agents'} failed to converge
            </>
          }
          detail="last converge errored."
        />
      )}

      {/* One card in place of the band, both breakdowns and the preview table,
          because all four are readings of the same failed request and four
          copies of one sentence is noise on the page an operator opens first.
          It deliberately does not cover the panels below it: those read their
          own queries and their own stream, and a page-level error branch used to
          blank five panels that had data because a sixth read failed. */}
      {fleet.isError ? (
        <Card className="items-center gap-6 py-16">
          <EmptyState
            tone="error"
            icon={AlertTriangle}
            title="could not load the fleet"
            hint="the controlplane request for the agents failed; the panels below read their own data and are unaffected."
          />
          {/* The query polls, so the card would clear itself on the next tick
              the controlplane answers - but an operator who has just restarted
              it should not have to wait out the interval, and a failed read
              with no way to ask again reads as a dead end. A refetch rather than
              an invalidate: nothing was written, so there is no stale cache to
              throw away. Disabled with a spinning icon while the request is
              out, the same treatment the audit log's refresh gets. */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fleet.refetch()}
            disabled={fleet.isFetching}
            aria-busy={fleet.isFetching}
          >
            <RefreshCw aria-hidden className={fleet.isFetching ? 'animate-spin' : undefined} />
            retry
          </Button>
        </Card>
      ) : (
        <>
          {/* One band, four numbers: how big the fleet is, and the three things
              that are wrong with it.

              There were fifteen tiles here across four bands, and they said the
              same things more than once. online/offline/unreachable is the "by
              status" donut below in another form; the operating systems and
              architectures counts are printed again as the captions of their own
              donuts; fleet health is online divided by total, which the first
              band already showed; and converged/converging/never-converged is a
              distribution the converge timeline draws over time and the agents
              table gives per host.

              What is left is what an operator does something about. Every tile
              carries the filter for its own number, so the count and the list
              behind it can never disagree - the reason "not reporting" exists as
              a filter at all is that this tile counts offline and unreachable
              together and had nowhere honest to link. The detail that was
              dropped is not gone, it is on /agents and /patch, one click away
              and better presented there.

              Each tile also loads on its own clock, because three queries feed
              them: the fleet read can have landed while the converge read is
              still out, and a tile that shows a skeleton is saying "not yet"
              where a 0 would have said "nothing wrong". */}
          {/* Four up from lg, not from sm. `Stat` truncates its label (it has
              to: the label shares a row with the icon and the cell is a grid
              item), and the labels here are the long ones - "converge failures"
              and "not reporting" need about 140px. Four columns gives that only
              from a ~700px container: rendered at 560 the band read "not repo…",
              "converge…", "behind c…", and the shell hands this page
              viewport - 16rem of sidebar from 768px up, so every viewport from
              640 to about 1000 was drawing one of those. At lg the same band
              renders the labels in full (confirmed at a 768px container), and
              below it two columns give each cell more width than the four-up
              desktop band has. The breakpoint itself is the one thing the audit
              harness cannot show - `lg:` is on there at every width - so it is
              reasoned from the shell's own sidebar rather than claimed as
              rendered. */}
          <StatBand cols="grid-cols-2 lg:grid-cols-4">
            <Stat
              label="agents"
              value={total}
              icon={<Server className="size-4" />}
              // Suppressed while the fleet is being read: the percentage is
              // computed from the same list, so it would read "0% online"
              // beside a skeleton. The tile's min height holds the space.
              sub={fleet.isPending ? undefined : `${healthPct}% online`}
              loading={fleet.isPending}
              to="/agents"
            />
            <Stat
              label="not reporting"
              value={offline + unreachable}
              icon={<CircleOff className="size-4" />}
              sub="offline or unreachable"
              alert={offline + unreachable > 0}
              loading={fleet.isPending}
              to="/agents"
              search={{ status: NOT_REPORTING }}
            />
            {/* No link, unlike its neighbours: the agents filter has a status
                dimension but no converge one, so the only destination available
                is the unfiltered fleet - which is exactly the "count something,
                then make the reader filter it again by hand" this band exists to
                avoid. It earns a `to` the day agent-filter can express "failed
                to converge". */}
            {/* `error` rather than an em dash passed as the value: Stat owns
                that rendering, and it attaches the word "unavailable" for a
                screen reader, which a dash on its own does not carry. It also
                suppresses `alert` while the number is unresolved, so nothing
                here has to guard it. */}
            <Stat
              label="converge failures"
              value={convergeFailed}
              icon={<AlertTriangle className="size-4" />}
              sub={
                states.isError ? 'the latest converge could not be read' : 'last converge errored'
              }
              alert={convergeFailed > 0}
              loading={fleet.isPending || states.isPending}
              error={states.isError}
            />
            {/* The fourth number is drift, not security.

                Security exposure already interrupts this page with a banner the
                moment it is non-zero, and has a nav entry of its own - so a tile
                for it reads 0 on a healthy fleet and repeats a banner on an
                unhealthy one. The same is true of "not reporting", which is
                bannered above, but that one is at least the fleet's headline
                liveness number.

                Nothing anywhere says how much of the fleet is actually running
                the configuration that was pushed. The comparison exists only per
                agent, on the state tab, and it is the question this product is
                for: you merged a change, is it out there. The sub line reports
                coverage rather than leaving a bare zero to be read as "all
                current" - a host that has never said which commit it converged
                from is neither behind nor current, and is counted in neither. */}
            {/* `error` covers more than a failed request here: a deployment
                with no git source, and one whose source has never synced a
                commit, have no number to show either. All three are "no answer"
                and the caption says which. */}
            <Stat
              label="behind config"
              value={behind}
              icon={<GitCommitHorizontal className="size-4" />}
              sub={driftCaption(source, reportingSha, total)}
              alert={behind > 0}
              loading={fleet.isPending || source.isPending}
              error={driftUnknown && !source.isPending}
              to="/agents"
              search={{ status: BEHIND_CONFIG }}
            />
          </StatBand>
        </>
      )}

      <ConvergeHistory />

      {!fleet.isError && (
        <>
          <StatBand cols="lg:grid-cols-3">
            <PieBreakdown title="by status" rows={byStatus} loading={fleet.isPending} />
            <PieBreakdown
              title="operating systems"
              description={`${byOperatingSystem.length} ${byOperatingSystem.length === 1 ? 'os' : 'systems'} in the fleet`}
              rows={byOperatingSystem}
              loading={fleet.isPending}
            />
            <PieBreakdown
              title="architectures"
              description={`${byArchitecture.length} ${byArchitecture.length === 1 ? 'architecture' : 'architectures'}`}
              rows={byArchitecture}
              loading={fleet.isPending}
            />
          </StatBand>

          <SectionCard title="agents" to="/agents">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>name</TableHead>
                  <TableHead>os / arch</TableHead>
                  <TableHead>last seen</TableHead>
                  <TableHead className="text-right">status</TableHead>
                </TableRow>
              </TableHeader>
              {/* The empty branch here is unreachable - a fleet of zero is the
                  whole-page state above - but it is passed anyway, with the copy
                  that page uses, because ListBody is what decides the order and
                  the day this panel stops being gated it must not invent a
                  different first-run sentence. */}
              <ListBody
                state={fleet}
                rows={recent.length}
                colSpan={AGENT_COLUMNS}
                subject="agents"
                skeletonRows={PREVIEW}
                empty={{ icon: Server, title: 'no agents yet', hint: FIRST_RUN_HINT }}
              >
                {recent.map((agent) => (
                  <TableRow key={agent.id}>
                    {/* RowName rather than a hand-rolled link: it is the same
                        anchor every list page uses, and the copy here was the
                        only one on this page with no focus ring, so tabbing
                        from a panel link into a row changed the ring's weight.
                        No RowLink around the row, though - two of the four
                        preview tables on this page have no per-row destination,
                        and a row that navigates in one card and does nothing in
                        the next teaches a click that mostly fails. */}
                    {/* whitespace-normal, because TableCell is nowrap by
                        default and these two cells hold the only unbounded
                        values in the row. In the render at a squeezed width,
                        `web-edge-07.eu-central-1.prod.internal` beside
                        `Microsoft Windows Server 2022 Datacenter / ppc64le`
                        made the table wider than its card, and Card is
                        overflow-hidden: "last seen" and "status" were clipped
                        off the right edge of the panel entirely, columns and
                        headers both.

                        break-words rather than break-all (§4): min-content
                        stays the longest hyphen-free run, so the column still
                        claims real width and only splits a token that genuinely
                        cannot fit. break-all here would let the browser size
                        this column at one character. */}
                    <RowName
                      className="min-w-36 whitespace-normal break-words"
                      to="/agents/$agentId"
                      params={{ agentId: agent.id }}
                    >
                      {agent.name}
                    </RowName>
                    <TableCell className="min-w-32 whitespace-normal break-words text-muted-foreground">
                      {agent.facts?.os && agent.facts?.arch ? (
                        `${agent.facts.os} / ${agent.facts.arch}`
                      ) : (
                        <>
                          {/* A host that has not reported its facts yet. The
                              dash is for the eye; the word is what a screen
                              reader needs in a column of platforms. */}
                          <span aria-hidden className="text-muted-foreground/40">
                            —
                          </span>
                          <span className="sr-only">not reported</span>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <DateTooltip date={agent.last_seen} />
                    </TableCell>
                    <TableCell className="text-right">
                      <StatusBadge status={agent.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </ListBody>
            </Table>
          </SectionCard>
        </>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <RecentRuns />
        <Schedules />
      </div>

      <EventsFeed />
    </Page>
  )
}
