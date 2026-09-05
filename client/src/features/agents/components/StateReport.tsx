import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { parseConvergeSummary } from '@/features/agents/converge'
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
        className="flex items-center gap-1 rounded-sm text-[11px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
          <div className="w-max min-w-full py-1 font-mono text-[11px] leading-relaxed">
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
        'border-b border-border bg-muted/40 px-4 py-2.5 text-xs',
        quiet ? 'text-muted-foreground' : 'font-medium',
      )}
      title={quiet ? text : undefined}
    >
      {quiet ? (
        <>
          <span className="font-medium">unchanged</span>
          <span className="text-muted-foreground/60"> &middot; {counts.unchanged} managed</span>
        </>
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
  headline,
  tone = 'muted',
  className,
}: {
  text: string
  headline?: string
  tone?: 'muted' | 'failed'
  className?: string
}) {
  const { summary, rows } = parse(text)

  return (
    <div
      className={cn(
        'overflow-auto rounded-xl bg-card ring-1',
        tone === 'failed' ? 'ring-destructive/30' : 'ring-foreground/10',
        className,
      )}
    >
      {/* The run's verdict sits above its counts, in the same box rather than a
          second one: the counts say a resource failed, this says the run did,
          and stacking them keeps the report one object on the page. */}
      {headline && (
        <p className="border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive">
          {headline}
        </p>
      )}
      {summary && <Summary text={summary} />}
      {rows.length === 0 ? (
        // A run can finish having touched nothing an operator would recognise as
        // a resource, and an empty bordered box looks like the console dropped
        // the report.
        <p className="px-4 py-3 text-xs text-muted-foreground">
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
                  <code className="min-w-0 break-all text-xs">{row.resource}</code>
                  <Badge variant={row.variant} title={row.label} className="max-w-[50%]">
                    {row.label}
                  </Badge>
                </div>
                {row.detail && (
                  <div
                    className={cn(
                      'break-words font-mono text-[11px]',
                      row.variant === 'error' ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {row.detail}
                  </div>
                )}
                {/* Keyed by resource so a re-poll of a running dry run does not
                    hand one resource's diff the expand state of another. */}
                {row.diff && (
                  <DiffView key={row.resource} resource={row.resource} lines={row.diff} />
                )}
              </li>
            ) : (
              <li key={i} className="break-words px-4 py-2.5 text-xs text-muted-foreground">
                {row.note}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  )
}
