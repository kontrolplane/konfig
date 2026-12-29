import { memo, useId, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { parseConvergeSummary } from '@/features/agents/converge'
import { subtextClass } from '@/components/typography'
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
  // "not run", not the wire word "skipped". pkg/types/resource.go reserves
  // `skipped` for a resource blocked by a *failed requisite*, and is explicit
  // that a satisfied guard (creates/unless/only_if) is an unchanged no-op and
  // never a skip - the agent reports one as `unchanged (only_if)`. So the two
  // readings "skipped" invites are both wrong here: it is not a guard doing its
  // job, and it is not a decision anybody took. The resource never ran, the
  // detail beside it names the requisite that stopped it, and whatever the host
  // holds for it is whatever it held before the run.
  if (l.startsWith('skipped')) return { label: 'not run', variant: 'warning' }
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

// How much of `text` is still inside an unclosed parenthetical, starting from
// `depth`.
//
// A failed resource's reason is not reliably one line. internal/agent/exec.go
// builds a command failure's error as `<argv>: <err>: <output>` from a 256KB
// bounded buffer of the command's combined stdout and stderr, and
// renderReport wraps that whole thing in `failed (...)` - so an apt-get that
// printed six lines of complaint arrives as a six-line parenthetical.
//
// Before this the report showed the first line only, one character short of it
// (slicing to a `lastIndexOf(')')` of -1 drops the final character), and every
// remaining line of stderr fell through to the note branch: free-floating grey
// lines that named no resource, below a failure whose reason had been cut. The
// cheaper alternative - "append any line that follows a resource to its detail"
// - swallows the genuine note lines the report also carries (a beacons count, a
// no-op line), because nothing else tells the two apart. Paren depth does: a
// note can only ever arrive once the parenthetical has closed.
function parenDepth(text: string, depth: number): number {
  for (const character of text) {
    if (character === '(') depth++
    else if (character === ')' && depth > 0) depth--
  }
  return depth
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
    let detail = ''
    if (open >= 0) {
      let depth = parenDepth(rest.slice(open), 0)
      if (depth === 0) {
        detail = rest.slice(open + 1, rest.lastIndexOf(')'))
      } else {
        // Consume the continuation lines into this resource's detail. `i` is the
        // loop's own cursor, so the lines taken here are not re-read below and
        // cannot become notes; a diff that follows still attaches to this row,
        // because `owner` is set after the reason has closed.
        const parts = [rest.slice(open + 1)]
        while (depth > 0 && i + 1 < lines.length) {
          i++
          const next = lines[i] ?? ''
          depth = parenDepth(next, depth)
          parts.push(depth === 0 ? next.slice(0, next.lastIndexOf(')')) : next)
        }
        detail = parts.join('\n')
      }
    }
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
  // aria-controls needs an id, and a report holds one of these per changed
  // resource, so the id cannot be a constant. useId over the resource name
  // because a resource id is a rendered path and is not a legal id fragment.
  const panelId = useId()

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        // Tabbing a twenty-resource report gives twenty of these buttons, so the
        // accessible name names the resource, and spells out the counts that
        // read as bare "+3 -1" on screen.
        aria-label={`${open ? 'hide' : 'show'} diff for ${resource}, ${added} added, ${removed} removed`}
        // focus-ring, the one outset focus treatment the console has (§6). The
        // hand-written `focus-visible:ring-2 ring-ring` this replaces was a
        // thinner, more opaque ring than every other control on the page, so
        // tabbing down a failed report changed ring weight halfway.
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
        <div id={panelId} className="mt-1.5 overflow-x-auto rounded-md ring-1 ring-foreground/10">
          {/* w-max keeps every line on one row; min-w-full makes the tints span
              the full width of the box rather than stopping at the longest
              line. */}
          <div className="w-max min-w-full py-1 font-mono text-2xs leading-relaxed">
            {/* Index keys, and the one place in this file where they are right:
                a diff's lines have no id of their own, two lines of a file are
                routinely byte-identical, and a hunk never reorders - it is
                re-parsed whole from the report text or not at all. */}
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
  // `skipped === 0` beside the other two, which it was missing. A skip is a
  // resource blocked by a failed requisite (pkg/types/resource.go), so it is
  // never the quiet steady state - and while a skip today implies a failure
  // upstream of it, reading "unchanged" off two of the three counts is the same
  // shape of bug as falling through to a healthy verdict: the count that says
  // resources did not run was the one not consulted. isNoopConverge in
  // converge.ts has always checked all three; this now agrees with it.
  const quiet =
    counts !== undefined && counts.changed === 0 && counts.failed === 0 && counts.skipped === 0

  return (
    <div
      className={cn(
        'border-b border-border bg-muted/40 px-4 py-2.5 text-ui',
        quiet ? 'text-muted-foreground' : 'font-medium',
      )}
      title={quiet ? text : undefined}
    >
      {quiet ? (
        <>
          <span className="font-medium">unchanged</span>
          {/* Not /60: this carries the count, and a 60% tint of muted text
              is under 4.5:1 in the light theme. */}
          <span className="tabular-nums"> &middot; {counts.unchanged} managed</span>
          {/* The full line, for anyone the `title` above cannot reach. The
              shortened reading is a visual economy - two of the three numbers
              in "0 changed, 0 failed, 12 unchanged" are zero - and a mouse-only
              hover was the only way back to the agent's own words. */}
          <span data-verbatim className="sr-only">
            {' '}
            ({text})
          </span>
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
//
// Memoised, and every prop is a string, so it renders when the report does and
// not when its host does. The parse below walks every line of a report that can
// run to hundreds of resources and their diffs, and the surfaces that host it
// re-render for reasons of their own: the task dialog sits under a five-second
// history poll, the dry-run dialogs under a 1.5s task poll. Almost none of
// those renders change the text.
export const StateReport = memo(function StateReport({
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
        <p className="border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-ui font-medium text-destructive">
          {headline}
        </p>
      )}
      {summary && <Summary text={summary} />}
      {rows.length === 0 ? (
        // A run can finish having touched nothing an operator would recognise as
        // a resource, and an empty bordered box looks like the console dropped
        // the report.
        <p className={cn(subtextClass, 'px-4 py-3')}>no per-resource lines in this report</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row, i) =>
            row.resource ? (
              // Keyed by the resource id, which is unique in a report (the agent
              // emits one line per resource) and stable across the re-polls a
              // running dry run gets. It was the array index, so a report whose
              // resources arrived in a different order on the next poll - or one
              // that grew a line above an existing resource - handed a row the
              // expand state, and for one render the diff, of a different
              // resource entirely. The inner `key={row.resource}` on DiffView
              // was a patch over exactly that; with the li keyed properly it has
              // nothing left to fix.
              <li key={row.resource} className="space-y-1 px-4 py-2.5">
                {/* items-start and a wrapping id, so a long rendered path wraps
                    inside the row instead of pushing the badge out.
                    break-words rather than the break-all it was (§4): a resource
                    id is "<kind>.<path>", which is structured, and in the narrow
                    render break-all split it as `...middlewares/eu-c |
                    entral-1/...-override-d | efaults.yml` - three lines each cut
                    mid-segment. break-words uses the `/` and `-` already in the
                    id. */}
                <div className="flex items-start justify-between gap-3">
                  <code className="min-w-0 break-words text-ui">{row.resource}</code>
                  {/* data-verbatim because an unrecognised verdict is shown as
                      the agent's own word (classify above), so this badge is
                      sometimes our copy and sometimes data - and nothing bounds
                      the length of the data case.
                      shape="block" (§3.2), not the `truncate` this carried. A
                      `pill` badge is `whitespace-nowrap overflow-hidden
                      justify-center`, and `truncate`'s ellipsis needs a block
                      container, so the cap did not truncate the word: it centred
                      it and sliced *both* ends. In the 560 render
                      `partially_applied_pending_reboot_window` read
                      `tially_applied_pending_reboot_win`, which is a verdict
                      this console invented. `block` keeps the max-w-1/2 cap and
                      wraps inside it, so the agent's word arrives whole - and
                      the mouse-only `title` that stood in for the missing
                      ellipsis has nothing left to recover.
                      wrap-anywhere rather than the shape's break-words: a
                      badge is `w-fit`, fit-content resolves to the min-content
                      width, and `overflow-wrap: break-word` does not reduce
                      min-content - so a verdict that is one snake_case token
                      sized the badge to the whole word and spilled out of the
                      max-w-1/2 cap it had just been given. `anywhere` is what
                      lets the cap decide the width. */}
                  <Badge
                    variant={row.variant}
                    shape="block"
                    data-verbatim
                    className="max-w-1/2 wrap-anywhere"
                  >
                    {row.label}
                  </Badge>
                </div>
                {row.detail && (
                  // whitespace-pre-wrap: a failure's reason quotes the command's
                  // own output, which is routinely several lines (see
                  // parenDepth). Collapsed to one line it read as a run-together
                  // sentence with the shell's line structure - which is what
                  // says where in the output the error is - thrown away.
                  <div
                    data-verbatim
                    className={cn(
                      'break-words whitespace-pre-wrap font-mono text-2xs',
                      row.variant === 'error' ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {row.detail}
                  </div>
                )}
                {row.diff && <DiffView resource={row.resource} lines={row.diff} />}
              </li>
            ) : (
              // A note has no id of its own and two identical notes are possible
              // (two beacons lines), so the index is part of the key - but it is
              // prefixed, so a note row and a resource row can never collide,
              // and an index that shifts remounts a row holding no state.
              <li
                key={`note:${i}`}
                data-verbatim
                className={cn(subtextClass, 'break-words whitespace-pre-wrap px-4 py-2.5')}
              >
                {row.note}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  )
})
