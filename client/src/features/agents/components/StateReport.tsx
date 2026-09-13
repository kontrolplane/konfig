import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { HintTooltip } from '@/components/HintTooltip'
import { parseConvergeSummary } from '@/features/agents/converge'
import type {
  ResourceChange,
  ResourceResult,
  ResourceVerdict,
  StateReportData,
} from '@/lib/api/types'
import { cn } from '@/lib/utils'

// Which Badge variant each verdict wears. managed (unchanged) is the healthy
// steady state, applied/would-change are changes (real or previewed) and share a
// variant so a preview reads as the same kind of event as the real thing, failed
// and skipped are problems. Variants match the state overview so the two views
// read the same.
type VerdictVariant = 'success' | 'warning' | 'error' | 'info' | 'outline'

// Classify a report line's verdict from the text after "<resource>: ".
//
// An agent running a newer build can report a verdict this console has never
// heard of. Falling through to a known verdict would tell an operator their
// fleet is fine on the strength of a word we failed to read, so show the word
// the agent actually sent in a neutral outline instead.
function classify(rest: string): { label: string; variant: VerdictVariant } {
  const l = rest.toLowerCase()
  if (l.startsWith('failed')) return { label: 'failed', variant: 'error' }
  if (l.startsWith('skipped')) return { label: 'skipped', variant: 'warning' }
  if (l.startsWith('would')) return { label: 'would change', variant: 'info' }
  if (l === 'unchanged' || l.startsWith('unchanged ') || l.startsWith('unchanged('))
    return { label: 'managed', variant: 'success' }
  if (l.startsWith('applied')) return { label: 'applied', variant: 'info' }
  return { label: (rest.split('(')[0] ?? rest).trim() || rest, variant: 'outline' }
}

// The four line shapes pkg/diff emits: a hunk header ("@@ -3,2 +3,2 @@"), then
// context, removals and additions, repeated per hunk (the differ is
// LCS-aligned, so a file with two distant edits reports two hunks rather than
// one spanning both). A `file` resource whose body differs reports
// "would change\n<diff>" (cmd/agent/file.go), so the diff arrives as the lines
// immediately after that resource's verdict line.
type DiffKind = 'hunk' | 'add' | 'del' | 'context'

interface DiffLine {
  kind: DiffKind
  text: string
}

// A hunk header is the only line that opens a diff, which is what makes the
// rest of the classification safe: "+"/"-"/" " are only read as diff markers
// once a header has been seen, so a note line that happens to begin with a
// dash is never swallowed into the preceding resource.
const HUNK = /^@@ .* @@$/

function diffKind(line: string): DiffKind | undefined {
  if (HUNK.test(line)) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  if (line.startsWith(' ')) return 'context'
  return undefined
}

// A parsed report row: a resource with its verdict, optional detail (the
// parenthetical reason, e.g. a failure message) and optional diff, or a plain
// note line (a beacon count, a no-op line) that is not per-resource.
interface ReportRow {
  resource?: string
  label?: string
  variant?: VerdictVariant
  detail?: string
  diff?: DiffLine[]
  note?: string
  // Only ever set from the structured report below. The text report has no
  // field-level changes and no per-resource timing in it at all - reconstructing
  // "mode 0644 -> 0600" out of prose is not something the parser could do even
  // in principle, which is half the reason the structure exists.
  changes?: ResourceChange[]
  durationMs?: number
}

// parse reads a converge report into a summary and per-resource rows.
//
// It tracks the resource a diff would attach to and whether one is running,
// resetting on any line that is not part of a diff, so a diff can only ever be
// owned by the resource line directly above it. A resource line is
// "<type>.<name>: <verdict>"; anything else, such as a beacons or no-op line, is
// a plain note.
//
// Blank lines need care. diff.go prefixes every line, so an empty line in the
// diffed body arrives as "-", "+" or a single space, and a truly empty line is
// not a diff line - but one is bridged anyway when a diff line follows it, since
// losing the rest of a diff to the note branch is the failure this fixes, while
// a trailing empty line from a report ending in a newline has nothing after it
// and still closes the diff. Diff lines are therefore taken verbatim, before the
// blank-line skip: a context line for an empty line in the file is a single
// space, and trimming it away would silently drop lines from the diff.
function parse(text: string): { summary?: string; rows: ReportRow[] } {
  let summary: string | undefined
  const rows: ReportRow[] = []
  let owner: ReportRow | undefined
  let inDiff = false

  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (owner) {
      const kind = diffKind(line)
      const bridged = inDiff && line === '' && diffKind(lines[i + 1] ?? '') !== undefined
      if (kind === 'hunk' || (inDiff && kind !== undefined) || bridged) {
        inDiff = true
        const diff = owner.diff ?? []
        diff.push({ kind: kind ?? 'context', text: line })
        owner.diff = diff
        continue
      }
      owner = undefined
      inDiff = false
    }

    if (line.trim() === '') continue
    if (line.toLowerCase().startsWith('summary:')) {
      summary = line.replace(/^summary:\s*/i, '')
      continue
    }
    const idx = line.indexOf(': ')
    const id = idx === -1 ? '' : line.slice(0, idx)
    if (idx === -1 || !id.includes('.')) {
      rows.push({ note: line })
      continue
    }
    const rest = line.slice(idx + 2)
    const { label, variant } = classify(rest)
    const open = rest.indexOf('(')
    const detail = open >= 0 ? rest.slice(open + 1, rest.lastIndexOf(')')) : ''
    const row: ReportRow = { resource: id, label, variant, detail }
    rows.push(row)
    owner = row
  }
  return { summary, rows }
}

// The structured report, preferred over the prose one wherever a task carries
// it.
//
// `Task.report` is `unknown` on the wire on purpose (a task carrying some other
// shape later must not fail a decode), so it is narrowed here rather than
// asserted, and anything unrecognisable falls through to the text parser. That
// fallback is not a nicety: every task recorded before the agent began sending
// structure has prose and nothing else, and a history that stopped rendering at
// the upgrade boundary would be worse than one that renders older runs with
// less detail.
function asStateReport(value: unknown): StateReportData | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as Partial<StateReportData>
  return Array.isArray(candidate.results) ? (candidate as StateReportData) : undefined
}

// Verdicts are a closed set on the wire, so unlike `classify` above there is no
// unknown-word case to preserve here: a verdict this console cannot name would
// have failed the decode in `asStateReport` and taken the text path instead.
// "managed" for `unchanged`, matching the state tab's vocabulary.
const VERDICT: Record<ResourceVerdict, { label: string; variant: VerdictVariant }> = {
  changed: { label: 'changed', variant: 'info' },
  unchanged: { label: 'managed', variant: 'success' },
  skipped: { label: 'skipped', variant: 'warning' },
  failed: { label: 'failed', variant: 'error' },
}

// A resource's unified diff arrives as one string rather than as the lines that
// follow its verdict, so it is split here instead of being accumulated by the
// parser's owner-tracking. Same classification either way, so the two paths
// cannot tint the same diff differently.
function splitDiff(diff: string | undefined): DiffLine[] | undefined {
  if (!diff) return undefined
  const lines = diff.split('\n')
  // A trailing newline is an artefact of the format, not an empty context line.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) return undefined
  return lines.map((text) => ({ kind: diffKind(text) ?? 'context', text }))
}

function fromResult(result: ResourceResult): ReportRow {
  const { label, variant } = VERDICT[result.verdict] ?? {
    label: result.verdict,
    variant: 'outline',
  }
  return {
    resource: result.id,
    label,
    variant,
    detail: result.reason,
    diff: splitDiff(result.diff),
    changes: result.changes?.length ? result.changes : undefined,
    durationMs: result.duration_ms,
  }
}

// The counts are stored on the report rather than derived from the results, so
// the summary line is rebuilt from them in the shape `parseConvergeSummary`
// already reads - one summary renderer for both paths.
function fromReport(report: StateReportData): { summary: string; rows: ReportRow[] } {
  return {
    summary: `${report.changed} changed, ${report.failed} failed, ${report.skipped} skipped, ${report.unchanged} unchanged`,
    rows: report.results.map(fromResult),
  }
}

// A per-resource duration, for finding the one slow resource in a slow converge.
// Sub-millisecond work reads as "<1ms" rather than "0ms", which would say the
// resource took no time rather than less time than the clock can see.
function duration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 1) return '<1ms'
  return `${Math.round(ms)}ms`
}

// Removals lean on destructive; additions take the primary tint, the strongest
// emphasis pairing the theme has. There is no green token here, so the +/- that
// diff.go prefixes every line with is what actually carries add-vs-remove: the
// tint only groups the lines, which is also why this stays readable to anyone
// who cannot separate the two colours. Hunk headers and context recede.
const DIFF_TINT: Record<DiffKind, string> = {
  hunk: 'bg-muted text-muted-foreground',
  add: 'bg-primary/10 text-primary',
  del: 'bg-destructive/10 text-destructive',
  context: 'text-foreground/70',
}

// Above this many lines a diff starts collapsed. A dry run over twenty
// resources has to stay scannable as twenty verdicts, but a two-line change is
// more use open than hidden behind a click.
const INLINE_DIFF_LINES = 10

// The diff for one resource: monospace, tinted per line, and scrolled inside
// its own box. The horizontal scroll is deliberately on this container rather
// than the report or the page: one long rendered template line must not make
// the whole dialog scroll sideways.
function DiffView({ resource, lines }: { resource: string; lines: DiffLine[] }) {
  const [open, setOpen] = useState(lines.length <= INLINE_DIFF_LINES)
  const added = lines.filter((line) => line.kind === 'add').length
  const removed = lines.filter((line) => line.kind === 'del').length
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        // Tabbing a twenty-resource report gives twenty of these buttons, so the
        // accessible name names the resource, and spells out the counts that
        // read as bare "+3 -1" on screen.
        aria-label={`${open ? 'hide' : 'show'} diff for ${resource}, ${added} added, ${removed} removed`}
        // `focus-ring`, not the outline-none/ring-2/ring-ring triple spelled out
        // again: that utility exists precisely so a disclosure inside a dialog
        // tabs with the same ring as the dialog around it.
        className="focus-ring flex items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <Chevron aria-hidden className="size-3" />
        {open ? 'hide diff' : 'show diff'}
        {/* The counts stand in for the diff while it is collapsed, so a row
            still says how big the change is without being expanded. */}
        <span aria-hidden className="font-mono tabular-nums">
          <span className="text-primary">+{added}</span>{' '}
          <span className="text-destructive">-{removed}</span>
        </span>
      </button>

      {open && (
        <div className="mt-1.5 overflow-x-auto rounded-md ring-1 ring-foreground/10">
          {/* w-max keeps every line on one row; min-w-full makes the tints span
              the full width of the box rather than stopping at the longest
              line. */}
          <div className="w-max min-w-full py-1 font-mono text-2xs leading-relaxed">
            {lines.map((line, i) => (
              <div key={i} className={cn('whitespace-pre px-2', DIFF_TINT[line.kind])}>
                {line.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// The run's own verdict, above the per-resource rows. A converge that changed
// nothing says so in one grey word rather than in "0 changed, 0 failed, 12
// unchanged": two of those three numbers are zero, and the rows below already
// carry the detail. The full line stays on hover, and a run that did something
// keeps its counts in full.
function Summary({ text }: { text: string }) {
  const counts = parseConvergeSummary(text)
  const quiet = counts !== undefined && counts.changed === 0 && counts.failed === 0

  return (
    <div
      className={cn(
        'border-b border-border bg-muted/40 px-4 py-2.5 text-ui',
        quiet ? 'text-muted-foreground' : 'font-medium',
      )}
    >
      {quiet ? (
        // Through the console's own tooltip rather than a native `title`, which
        // is mouse-only, unstyled, and the one hint in this component that
        // ignored the disable-tooltips preference - the same reasoning already
        // written out four times across the agent tabs. And full
        // muted-foreground, not /60: the managed count is the entire payload of
        // a quiet converge, and muted-on-muted falls under 4.5:1 on the light
        // ground.
        <HintTooltip underline={false} hint={text}>
          <span className="font-medium">unchanged</span>
          <span className="text-muted-foreground"> &middot; {counts.unchanged} managed</span>
        </HintTooltip>
      ) : (
        text
      )}
    </div>
  )
}

// Renders a per-resource converge/dry-run report as a clean list: each resource
// with a verdict badge and, for a failure or skip, the reason beneath.
// `tone` tints the ring when the run failed overall, and `headline` is the run's
// own failure ("1 of 34 resource(s) failed"), which the agent sends beside the
// report rather than inside it.
export function StateReport({
  text,
  report,
  headline,
  tone = 'muted',
  className,
}: {
  text: string
  // The structured report off the task, when it has one. `unknown` because that
  // is what `Task.report` is; it is narrowed, not asserted.
  report?: unknown
  headline?: string
  tone?: 'muted' | 'failed'
  className?: string
}) {
  const structured = asStateReport(report)
  const parsed = structured ? fromReport(structured) : parse(text)
  const { summary, rows } = parsed

  return (
    // Card, not `rounded-xl bg-card ring-1 ring-foreground/10` written out by
    // hand - which is character for character what Card emits. The tasks tab one
    // file over calls this exact anti-pattern out ("spelling it out is how a
    // table stops matching the cards beside it") while importing a component
    // that committed it.
    //
    // The max height lives here rather than at each call site. Four of them
    // hard-coded `max-h-[28rem]`, with a comment asking that they be kept in
    // sync; this component owns its own scroll container, so it can own the
    // height too.
    <Card
      className={cn(
        'max-h-[28rem] gap-0 overflow-auto p-0',
        tone === 'failed' && 'ring-destructive/30',
        className,
      )}
    >
      {/* The run's verdict sits above its counts, in the same box rather than a
          second one: the counts say a resource failed, this says the run did,
          and stacking them keeps the report one object on the page. */}
      {headline && (
        <p className="border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-ui font-medium text-destructive">
          {headline}
        </p>
      )}
      {summary && <Summary text={summary} />}
      {rows.length === 0 ? (
        // A run can finish having touched nothing an operator would recognise as
        // a resource, and an empty bordered box looks like the console dropped
        // the report.
        <p className="px-4 py-3 text-ui text-muted-foreground">
          no per-resource lines in this report
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row, i) =>
            row.resource ? (
              <li key={i} className="space-y-1 px-4 py-2.5">
                {/* break-all on the id and items-start so a long rendered path
                    wraps inside the row instead of pushing the badge out. */}
                <div className="flex items-start justify-between gap-3">
                  <code className="min-w-0 break-all text-ui">{row.resource}</code>
                  <div className="flex shrink-0 items-center gap-2">
                    {/* How long this resource took, which is what finds the one
                        slow resource in a slow converge. Only from the
                        structured report - the prose one never carried it. */}
                    {row.durationMs !== undefined && (
                      <span className="text-2xs tabular-nums text-muted-foreground">
                        {duration(row.durationMs)}
                      </span>
                    )}
                    {/* No `title` and no `max-w-[50%]`. The native tooltip
                        repeated the badge's own visible label, so it added
                        nothing while bypassing the console's tooltip
                        preference - and badgeVariants sets
                        `overflow-hidden whitespace-nowrap`, so the width cap
                        hard-clipped an unrecognised verdict from a newer agent
                        (the one case `classify` exists to preserve verbatim)
                        with no ellipsis and no way to read the rest. */}
                    {/* data-verbatim, because `classify` deliberately passes an
                        unrecognised verdict through verbatim, and
                        `[data-slot='badge']` is one of the elements index.css
                        lowercases - so the one word this component goes out of
                        its way to preserve was being rewritten on its way to the
                        screen. */}
                    <Badge data-verbatim variant={row.variant}>
                      {row.label}
                    </Badge>
                  </div>
                </div>
                {row.detail && (
                  <div
                    className={cn(
                      'break-words font-mono text-2xs',
                      row.variant === 'error' ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {row.detail}
                  </div>
                )}
                {/* What actually moved, field by field. A diff answers this for
                    a file; for a service, a user or a package there was nothing
                    at all - "changed" and no statement of what changed. */}
                {row.changes && (
                  <ul className="space-y-0.5 font-mono text-2xs text-muted-foreground">
                    {row.changes.map((change, j) => (
                      <li key={j} className="break-words">
                        <span className="text-foreground">{change.field}</span>{' '}
                        <span className="text-destructive">{change.from || '(unset)'}</span>
                        {' \u2192 '}
                        <span className="text-primary">{change.to || '(unset)'}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {/* Keyed by resource so a re-poll of a running dry run does not
                    hand one resource's diff the expand state of another. */}
                {row.diff && (
                  <DiffView key={row.resource} resource={row.resource} lines={row.diff} />
                )}
              </li>
            ) : (
              // A note line is whatever the agent chose to say, so it keeps its
              // own casing too.
              <li
                key={i}
                data-verbatim
                className="break-words px-4 py-2.5 text-ui text-muted-foreground"
              >
                {row.note}
              </li>
            ),
          )}
        </ul>
      )}
    </Card>
  )
}
