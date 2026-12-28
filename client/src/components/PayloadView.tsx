import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import { CheckIcon, ChevronDown, ChevronRight, CopyIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { DesiredState } from '@/lib/api/types'
import { buildStateSections, countStateResources, type StateRow } from '@/features/agents/state'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
import { cn } from '@/lib/utils'
import { labelClass } from '@/components/typography'

// A dispatched payload, read as what it is rather than as a JSON dump.
//
// The shape that made the dump unreadable is the state task's: cmd/controlplane's
// dispatchStateRun sends `{state, test, fast}`, and that state is the agent's
// whole desired state, so every managed file's content arrives as one enormous
// string with its newlines escaped. Pretty-printing JSON does nothing for that —
// the escapes are inside the string, not between the keys.
//
// So a state payload is laid out the way the agent's state tab lays the same
// document out (src/lib/state.ts reads both), file contents render as the files
// they are, and anything else falls back to a field list. The raw JSON is one
// click away throughout, because a payload is evidence: an operator chasing a
// dispatch has to be able to see the exact bytes that went out.

// Above this many lines a body starts collapsed. A payload pane sits beside the
// run's report in a dialog and has to stay scannable as a list of resources, but
// a four-line file is more use open than hidden behind a click.
const INLINE_BODY_LINES = 8

// Hard ceilings, in characters, on what reaches the DOM and the tokeniser.
//
// Both are about the same payload: an event's data carries a whole command's
// stdout, and `konfig query` over a big host can put megabytes in one field.
// Two separate failures came out of that, and neither of them looked like a
// slow render - they looked like the tab dying.
//
// `HIGHLIGHT_CHARS` is the lower of the two because tokenising is synchronous
// main-thread work with no yield and no way to cancel it (lib/highlight.ts runs
// at roughly 60ms a megabyte in V8), and its output is a span per token, so a
// highlighted body costs several DOM nodes per word where plain text costs one.
// At a few kilobytes both are free; at two megabytes they are a frozen tab.
// Above the ceiling the text renders unhighlighted, which is a React text node
// - escaped by React itself, and one node.
//
// `BODY_CHARS` is what is put in the document at all. The browser will hold a
// two-megabyte text node, but the pane lives inside a dialog that also holds
// the run's report, and the layout cost of it is paid on every resize.
//
// Neither cap touches `copy`, which always copies the whole payload: the pane
// is evidence, and a truncated copy would be a quietly wrong one.
const HIGHLIGHT_CHARS = 40_000
const BODY_CHARS = 200_000

// Serialising a payload for the raw pane and the clipboard.
//
// `JSON.stringify` is not a safe call on a value this component does not own.
// It throws on a circular structure and on a bigint, and it exhausts the stack
// on a deeply nested one - and because the raw json is computed during render
// for the summary and the copy button, a throw here is not a broken pane, it is
// an unmounted tree: a white page where the operator's evidence was.
//
// The plain call is tried first because it is the exact answer and covers every
// real payload. Only once it has failed do we fall back to a replacer, and
// there the `seen` set cannot distinguish a cycle from the same object
// referenced twice - it reports both as [circular]. That imprecision is
// acceptable only on this path, because reaching it already means the value was
// not plain JSON.
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'undefined'
  } catch {
    // Fall through to the tolerant pass.
  }

  const seen = new WeakSet<object>()
  try {
    return (
      JSON.stringify(
        value,
        (_key, val: unknown) => {
          if (typeof val === 'bigint') return `${val}`
          if (typeof val === 'function') return '[function]'
          if (val === null || typeof val !== 'object') return val
          if (seen.has(val)) return '[circular]'
          seen.add(val)
          return val
        },
        2,
      ) ?? 'undefined'
    )
  } catch {
    // A structure deep enough to exhaust the stack does it on this pass too,
    // and a `toJSON` that throws throws twice. Say so rather than crash: the
    // laid-out view above still reads the payload one level at a time, so the
    // pane is not empty, and "this is too deep to serialise" is a true
    // statement about the payload an operator can act on.
    return '/* this payload could not be serialised as json */'
  }
}

// A resource's content, a command's script, or a nested value: monospace, in its
// own box, and collapsed when long. The horizontal scroll is deliberately on this
// container rather than the pane: one long rendered template line must not make
// the whole dialog scroll sideways.
//
// memo, and the line count memoised, because a Body's props are a string and a
// label and almost never change while the pane is up - but the pane re-renders
// on every copy flash and raw toggle. The count was `body.split('\n').length`
// per render, which for a multi-megabyte stdout allocated an array of every
// line just to read its length, on each of those re-renders, for each body.
const Body = memo(function Body({
  body,
  language,
  label,
}: {
  body: string
  language?: CodeLanguage
  label: string
}) {
  const lineCount = useMemo(() => countLines(body), [body])
  const [open, setOpen] = useState(lineCount <= INLINE_BODY_LINES)
  const paneId = useId()

  // What actually reaches the document. A body over the ceiling is cut at it
  // and says so, rather than being pasted in whole: see BODY_CHARS above.
  const clipped = body.length > BODY_CHARS
  const shown = clipped ? body.slice(0, BODY_CHARS) : body

  // The language has to reach the highlighter, not just the class name on the
  // <code>: without it every body was tokenised with the default hcl grammar
  // under a language-bash or language-json label, so `--flag=1` came out as an
  // hcl property and json keys as strings.
  //
  // Gated on `open` as well, because a collapsed body is not rendered and a
  // payload holding twenty long files was tokenising all twenty of them on
  // mount to throw the result away. And gated on length, because past the
  // ceiling the tokeniser is the slow thing on the page.
  const html = useMemo(
    () =>
      open && language && shown.length <= HIGHLIGHT_CHARS ? highlightCode(shown, language) : '',
    [open, language, shown],
  )
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <div>
      {lineCount > INLINE_BODY_LINES && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={paneId}
          // A payload can hold twenty of these buttons, so the accessible name
          // says which resource this one belongs to.
          aria-label={`${open ? 'hide' : 'show'} ${label}, ${lineCount} lines`}
          className="focus-ring flex items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Chevron aria-hidden className="size-3" />
          {open ? 'hide' : 'show'}{' '}
          {/* `label` is a resource name or a payload key - data, inside a
              <button>, which index.css lowercases. Without data-verbatim a key
              named AWS_REGION read as "show aws_region", which is not the key
              the controlplane was sent. */}
          <span data-verbatim>{label}</span>
          <span aria-hidden className="tabular-nums">
            {lineCount} lines
          </span>
        </button>
      )}
      {open && (
        <pre
          id={paneId}
          className="mt-1.5 overflow-x-auto rounded-md bg-muted/50 px-2.5 py-2 font-mono text-2xs leading-relaxed ring-1 ring-foreground/10"
        >
          {html ? (
            <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            shown
          )}
          {clipped && (
            // Stated in the pane rather than left as a silent cut: a body that
            // just stops is indistinguishable from a payload the controlplane
            // truncated, and the two send an operator to different places.
            <span className="mt-2 block text-muted-foreground">
              {`\n/* ${(body.length - BODY_CHARS).toLocaleString()} more characters not shown. use copy for the whole payload. */`}
            </span>
          )}
        </pre>
      )}
    </div>
  )
})

// `split('\n').length` without materialising the lines.
function countLines(text: string): number {
  let n = 1
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n += 1
  return n
}

// One resource in a state payload: its name, the path or url it acts on, the
// fields that decide what it does, and its content when it carries one.
//
// memo because a state payload can declare thousands of resources and `row`
// comes out of a memoised `buildStateSections`, so it is the same object until
// the payload itself changes; a copy flash or raw toggle on the pane no longer
// walks every row. content-visibility lets the browser skip layout and paint
// for the rows scrolled out of the pane, which is most of them on a big host;
// `auto` in the intrinsic size remembers each row's real height once it has
// been rendered, so the scrollbar does not jump as rows come into view.
const ResourceRow = memo(function ResourceRow({ row }: { row: StateRow }) {
  return (
    <li className="space-y-1 px-3 py-2 [contain-intrinsic-size:auto_3rem] [content-visibility:auto]">
      {/* break-words, not the break-all this carried: a resource name and its
          path both wrap inside the row rather than widening the pane, but they
          break at their own hyphens instead of mid-word. Proved side by side at
          a fixed 180px in WebKit - break-all rendered
          `kubernetes.io/cluster-ser`/`vice-account-name` where break-words
          rendered `kubernetes.io/cluster-`/`service-account-name`. And min-content
          stays the longest hyphen-run rather than one character, so this row
          claims real width before it yields any. */}
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <code className="min-w-0 break-words text-ui">{row.name}</code>
        {row.detail && (
          <span className="break-words font-mono text-2xs text-muted-foreground">{row.detail}</span>
        )}
      </div>
      {row.badges.length > 0 && (
        <div className="break-words font-mono text-2xs text-muted-foreground">
          {row.badges.join('  ·  ')}
        </div>
      )}
      {row.body && <Body body={row.body} language={row.language} label={`${row.name} content`} />}
    </li>
  )
})

// A field name whose value is a script, so it is highlighted as one. Everything
// else is left plain: guessing wrong colours a path like a keyword.
const BASH_FIELDS = new Set(['command', 'run', 'script'])

// Whether a string is better shown as a block than on the label's line. Long
// single-line values (a rendered command, a report) are what a truncating inline
// value hides, and hiding them is the complaint this whole component answers.
const INLINE_VALUE_CHARS = 60

// One key of a payload that is not a desired state: a function's arguments, an
// event's data. Scalars sit beside the name, text and nested values get a block.
//
// memo because `value` is read straight off the payload, so it is referentially
// stable, and a nested value is serialised in render below: without it every
// copy flash and raw toggle re-ran `safeStringify` over every nested field.
const Field = memo(function Field({ name, value }: { name: string; value: unknown }) {
  // shrink-0, so a key never wraps: it is the shortest thing in the row and the
  // one an operator scans down. break-words rather than the break-all this
  // carried is only the escape hatch behind that - a key long enough to need
  // the whole row (an env var name, a templated field) then breaks at its own
  // `_`-free hyphen runs instead of mid-word, and cannot slice a short key.
  const label = (
    <dt className="shrink-0 break-words font-mono text-2xs text-muted-foreground">{name}</dt>
  )

  // null and undefined are told apart on purpose. They are not the same thing
  // in a dispatch: a null is a field the controlplane sent empty, and an
  // undefined is a field it did not send - JSON.stringify drops the key
  // entirely, so the raw pane and this list would otherwise disagree about
  // whether the key exists at all.
  if (value === null || value === undefined) {
    return (
      <div className="flex items-baseline justify-between gap-3 px-3 py-2">
        {label}
        <dd className="font-mono text-ui text-muted-foreground">
          {value === null ? 'null' : 'not set'}
        </dd>
      </div>
    )
  }

  if (typeof value === 'string') {
    const block = value.includes('\n') || value.length > INLINE_VALUE_CHARS
    if (!block) {
      return (
        <div className="flex items-baseline justify-between gap-3 px-3 py-2">
          {label}
          {/* break-words: an inline value is under INLINE_VALUE_CHARS and on a
              full-width pane is one line, so what this class decides is only
              how the narrow reading breaks. break-all sliced
              `environment=productio`/`n,datacentre=` off a selector; break-words
              takes the hyphens in `eu-central-1` first. A comma is not a CSS
              break opportunity, so a long selector still yields mid-token in the
              last resort - raw json and copy are the recourse for that. */}
          <dd className="min-w-0 break-words font-mono text-ui">{value === '' ? '""' : value}</dd>
        </div>
      )
    }
    return (
      <div className="space-y-1 px-3 py-2">
        {label}
        <dd>
          <Body body={value} language={BASH_FIELDS.has(name) ? 'bash' : undefined} label={name} />
        </dd>
      </div>
    )
  }

  if (typeof value === 'object') {
    return (
      <div className="space-y-1 px-3 py-2">
        {label}
        <dd>
          {/* safeStringify, not JSON.stringify: a nested value is the likeliest
              place a cycle or a bigint arrives, and a throw here takes the
              whole page rather than this one field. */}
          <Body body={safeStringify(value)} language="json" label={name} />
        </dd>
      </div>
    )
  }

  return (
    <div className="flex items-baseline justify-between gap-3 px-3 py-2">
      {label}
      {/* A number or a boolean, so this never wraps in practice; break-words
          rather than break-all for the same reason as the string case above. */}
      <dd className="min-w-0 break-words font-mono text-ui">{String(value)}</dd>
    </div>
  )
})

// A state task's payload is `{state, test, fast}`. Anything else — a shell
// command, a package name, an event's data — is read as a flat field list.
function desiredState(payload: Record<string, unknown>): DesiredState | undefined {
  const state = payload['state']
  if (!state || typeof state !== 'object' || Array.isArray(state)) return undefined
  return state as DesiredState
}

// The keys a state payload carries besides the state itself. Listed rather than
// dropped: a key this console has never heard of is still something the control
// plane sent, and silently hiding it would make the pane lie about the dispatch.
const STATE_KEYS = new Set(['state', 'test', 'fast'])

// Every key of a desired state this console knows how to read, so the ones it
// does not can be shown instead of dropped.
//
// Agents upgrade independently of this console, which means an agent one
// release ahead dispatches resource kinds that were not in `DesiredState` when
// this bundle was built. `buildStateSections` reads named fields, so such a
// kind produced no section, contributed nothing to the "N resources" count, and
// vanished: the pane reported a smaller dispatch than the one that went out,
// which on a page whose whole purpose is showing what was sent is the worst
// failure it has.
//
// Typed as a total map over `keyof DesiredState` rather than a `Set<string>` on
// purpose, and this is the one place the choice matters: when the generated
// types gain a resource kind, this object stops compiling, and whoever
// regenerated them is told that `buildStateSections` needs a section for it.
// A `Set<string>` would have accepted the new key silently and let the console
// go on under-reporting.
const KNOWN_STATE_KEYS: Record<keyof DesiredState, true> = {
  files: true,
  packages: true,
  services: true,
  commands: true,
  users: true,
  groups: true,
  crons: true,
  gits: true,
  archives: true,
  sysctls: true,
  mounts: true,
  kernel_modules: true,
  lines: true,
  blocks: true,
  pkgrepos: true,
  systemd_units: true,
  beacons: true,
  // Not resource kinds: provenance, outcomes and commit metadata the state tab
  // uses. Known, so they are not reported as unrecognised, and not listed as
  // fields either, because they are not part of what was dispatched.
  sources: true,
  outcomes: true,
  converged_at: true,
  orphans: true,
  converged_sha: true,
  source_sha: true,
}

// Keys inside the state that this console has no section for, with anything
// empty left out: a newer agent that sends `zfs_datasets: null` for a kind this
// host declares nothing of is not news.
function unknownStateKeys(state: DesiredState): { key: string; value: unknown }[] {
  // `DesiredState` has no index signature, which is the point of it - so the
  // widening is done once, here, rather than at each read.
  const bag = state as unknown as Record<string, unknown>
  return Object.keys(bag)
    .filter((key) => {
      if (key in KNOWN_STATE_KEYS) return false
      const value = bag[key]
      if (value === null || value === undefined) return false
      return !(Array.isArray(value) && value.length === 0)
    })
    .map((key) => ({ key, value: bag[key] }))
}

// Memoised so an absent payload does not hand the work below a fresh `{}` on
// every render: the state view re-tokenises every file it holds.
//
// What the payload is, in one line: a state's size and how it was dispatched,
// or how many fields a function's arguments carry.
//
// The component itself is memo'd because its hosts re-render it on a timer: the
// job detail page polls every few seconds, and TanStack's structural sharing
// hands back the same `payload` object while the job has not changed, so the
// whole pane can skip rather than re-walk the payload on every poll.
export const PayloadView = memo(function PayloadView({
  payload,
  className,
}: {
  payload?: Record<string, unknown>
  className?: string
}) {
  const [raw, setRaw] = useState(false)
  const [copied, setCopied] = useState(false)
  const rawPaneId = useId()

  // `payload` is typed as an object map, but it is `any` at the wire and every
  // value under it is `any`, so the root is only an object by convention. A
  // string or an array root ran `Object.keys` over it and rendered a field per
  // character index. Anything that is not a plain object is handed to the raw
  // reading instead, which can state it honestly.
  const data = useMemo(
    () => (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}),
    [payload],
  )
  const foreign = !!payload && payload !== data
  // Serialised only when something on screen reads it - the raw pane, or the
  // body a non-object payload is shown as. The laid-out view never does, and a
  // state payload carries every managed file, so stringifying it on mount was a
  // full pass over megabytes for a button most operators never press. The copy
  // button serialises on click instead (see `serialise`).
  const serialise = () => safeStringify(foreign ? payload : data)
  const json = useMemo(
    () => (raw || foreign ? safeStringify(foreign ? payload : data) : ''),
    [raw, foreign, payload, data],
  )
  const state = desiredState(data)
  const sections = useMemo(() => (state ? buildStateSections(state) : []), [state])

  // The raw pane is capped the same way a body is: see HIGHLIGHT_CHARS and
  // BODY_CHARS. The bug this closes is specific - a 2MB event payload turned
  // `raw json` into a button that froze the tab, because the tokeniser's
  // per-token slice makes it quadratic, and it ran synchronously during render
  // with the click still being processed.
  const rawClipped = json.length > BODY_CHARS
  const rawShown = rawClipped ? json.slice(0, BODY_CHARS) : json
  const jsonHtml = useMemo(
    () => (raw && rawShown.length <= HIGHLIGHT_CHARS ? highlightCode(rawShown, 'json') : ''),
    [raw, rawShown],
  )

  const keys = useMemo(() => Object.keys(data), [data])
  // Resource kinds a newer agent sent that this console has no section for.
  const unknown = useMemo(() => (state ? unknownStateKeys(state) : []), [state])
  let summary: string
  if (state) {
    const count = countStateResources(sections)
    summary = [
      `${count} resource${count === 1 ? '' : 's'}`,
      // Stated in the header, not just further down, because the count beside
      // it is the number this console could read and not the size of the
      // dispatch. An operator comparing it against the agent's own report has
      // to be told the difference rather than left to find it.
      unknown.length > 0
        ? `${unknown.length} unrecognised ${unknown.length === 1 ? 'kind' : 'kinds'}`
        : undefined,
      data['test'] === true ? 'dry run' : undefined,
      data['fast'] === true ? 'fast path' : undefined,
    ]
      .filter(Boolean)
      .join(' · ')
  } else if (foreign) {
    summary = `${typeof payload === 'object' ? 'array' : typeof payload} payload`
  } else {
    summary = keys.length === 0 ? 'empty' : `${keys.length} field${keys.length === 1 ? '' : 's'}`
  }

  const extras = state ? keys.filter((key) => !STATE_KEYS.has(key)) : keys

  // The copy button's "copied" flash is a timer, which is outside React and so
  // has to be cleaned up: the pane lives in a dialog, and closing it within the
  // 1.4s left the timeout to fire against an unmounted component.
  const flash = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(flash.current), [])

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10',
        className,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/40 px-3 py-2">
        <span className="min-w-0 truncate text-2xs text-muted-foreground">{summary}</span>
        <div className="flex shrink-0 items-center gap-3">
          <button
            type="button"
            aria-label="copy payload as json"
            onClick={() => {
              // Awaited rather than fired and forgotten: a denied clipboard
              // permission rejects, and the pane used to flash "copied" over a
              // clipboard that still held whatever was in it before - on a
              // surface an operator is using as evidence. An unhandled
              // rejection here also surfaced as a console error.
              //
              // And a failure is said out loud, the way CodeBlock does it.
              // Resetting the label quietly left the operator to notice that
              // nothing flashed - and a non-secure context has no
              // `navigator.clipboard` at all, where the optional chain made the
              // click do nothing whatsoever. The async wrapper puts that case
              // through the same catch as a denied permission.
              void (async () => navigator.clipboard.writeText(json || serialise()))()
                .then(() => {
                  setCopied(true)
                  clearTimeout(flash.current)
                  flash.current = setTimeout(() => setCopied(false), 1400)
                })
                .catch(() => {
                  setCopied(false)
                  toast.error('could not copy to clipboard')
                })
            }}
            className="focus-ring flex items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {copied ? (
              <CheckIcon aria-hidden className="size-3" />
            ) : (
              <CopyIcon aria-hidden className="size-3" />
            )}
            {copied ? 'copied' : 'copy'}
          </button>
          {/* Same reason as CodeBlock's: the button's name is fixed by
              aria-label, so its visible "copied" never reaches a screen
              reader. Always mounted and only the text changes, which is what
              makes the region announce. */}
          <span role="status" className="sr-only">
            {copied ? 'payload copied to the clipboard' : ''}
          </span>
          {/* The laid-out view is a reading of the payload; this is the payload.
              Anything the reading gets wrong has to stay one click away. */}
          <button
            type="button"
            aria-pressed={raw}
            aria-controls={rawPaneId}
            onClick={() => setRaw((r) => !r)}
            className={cn(
              'focus-ring rounded-sm text-2xs transition-colors hover:text-foreground',
              raw ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            raw json
          </button>
        </div>
      </div>

      <div id={rawPaneId} className="min-h-0 flex-1 overflow-auto">
        {raw ? (
          // A focusable, named region for the same reason as CodeBlock's pane:
          // raw json is the widest thing this pane draws, and a scroll region
          // with no tab stop can only be panned with a pointer.
          <pre
            tabIndex={0}
            role="region"
            aria-label="raw payload json"
            className="focus-ring-inset overflow-x-auto px-3 py-2.5 font-mono text-2xs leading-relaxed"
          >
            {/* Only the highlighted path goes through dangerouslySetInnerHTML,
                and only lib/highlight.ts writes that html: it escapes & < > in
                every token's text and the only interpolated attribute is its
                own token class, from a fixed list of rule names. A payload
                string can therefore contribute text nodes but never a tag or
                an attribute. Above the cap there is no html at all and the
                json is a React child, escaped by React. */}
            {jsonHtml ? (
              <code className="language-json" dangerouslySetInnerHTML={{ __html: jsonHtml }} />
            ) : (
              <code className="language-json">{rawShown}</code>
            )}
            {rawClipped && (
              <span className="mt-2 block text-muted-foreground">
                {`\n/* ${(json.length - BODY_CHARS).toLocaleString()} more characters not shown. copy takes the whole payload. */`}
              </span>
            )}
          </pre>
        ) : foreign ? (
          // Not an object, so there are no fields to lay out. Named for what it
          // is and shown whole: "no payload" would be a lie about a payload
          // that is simply not shaped the way this pane reads.
          <div className="px-3 py-2.5">
            <Body body={json} language="json" label="payload" />
          </div>
        ) : keys.length === 0 ? (
          <p className="px-3 py-2.5 text-ui text-muted-foreground">no payload</p>
        ) : (
          <>
            {state && (
              <>
                {sections.every((s) => s.rows.length === 0) && unknown.length === 0 && (
                  // A converge of an empty state is a real dispatch, and an empty
                  // pane would read as the console having dropped the payload.
                  //
                  // Gated on `unknown` too: a state made entirely of kinds this
                  // console does not know builds no sections either, and
                  // "declares no resources" over a screenful of them would be
                  // the pane contradicting itself.
                  <p className="px-3 py-2.5 text-ui text-muted-foreground">
                    this state declares no resources
                  </p>
                )}
                {sections.map(
                  ({ icon: Icon, label, rows }) =>
                    rows.length > 0 && (
                      <section key={label} className="border-b border-border last:border-b-0">
                        <h4
                          className={cn(
                            labelClass,
                            'flex items-center gap-1.5 bg-muted/30 px-3 py-1.5',
                          )}
                        >
                          <Icon aria-hidden className="size-3.5" /> {label}
                          <span className="tabular-nums text-muted-foreground">{rows.length}</span>
                        </h4>
                        <ul className="divide-y divide-border">
                          {rows.map((row) => (
                            <ResourceRow key={row.id} row={row} />
                          ))}
                        </ul>
                      </section>
                    ),
                )}
                {unknown.length > 0 && (
                  // Shown as raw fields rather than dressed up as resources:
                  // this console does not know what the kind's fields mean, and
                  // guessing which one is the name would misreport it. The
                  // heading says plainly why it looks different, so the reading
                  // is "a newer agent sent this" and not "the console broke".
                  <section className="border-b border-border last:border-b-0">
                    <h4
                      className={cn(
                        labelClass,
                        'flex items-center gap-1.5 bg-muted/30 px-3 py-1.5',
                      )}
                    >
                      unrecognised resource kinds
                      <span className="tabular-nums text-muted-foreground">{unknown.length}</span>
                    </h4>
                    <p className="px-3 pt-2 text-2xs text-muted-foreground">
                      this agent reported kinds newer than this console. shown as sent.
                    </p>
                    <dl className="divide-y divide-border">
                      {unknown.map(({ key, value }) => (
                        <Field key={key} name={key} value={value} />
                      ))}
                    </dl>
                  </section>
                )}
              </>
            )}
            {extras.length > 0 && (
              <dl className="divide-y divide-border border-t border-border first:border-t-0">
                {extras.map((key) => (
                  <Field key={key} name={key} value={data[key]} />
                ))}
              </dl>
            )}
          </>
        )}
      </div>
    </div>
  )
})
