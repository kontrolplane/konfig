import { useMemo, useState } from 'react'
import { CheckIcon, ChevronDown, ChevronRight, CopyIcon } from 'lucide-react'
import type { DesiredState } from '@/lib/api/types'
import { buildStateSections, countStateResources, type StateRow } from '@/features/agents/state'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
import { cn, useCopyFlash } from '@/lib/utils'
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

// A resource's content, a command's script, or a nested value: monospace, in its
// own box, and collapsed when long. The horizontal scroll is deliberately on this
// container rather than the pane: one long rendered template line must not make
// the whole dialog scroll sideways.
function Body({ body, language, label }: { body: string; language?: CodeLanguage; label: string }) {
  const lines = body.split('\n')
  const [open, setOpen] = useState(lines.length <= INLINE_BODY_LINES)
  // The language has to reach the highlighter, not just the class name on the
  // <code>: without it every body was tokenised with the default hcl grammar
  // under a language-bash or language-json label, so `--flag=1` came out as an
  // hcl property and json keys as strings.
  const html = useMemo(() => (language ? highlightCode(body, language) : ''), [body, language])
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <div>
      {lines.length > INLINE_BODY_LINES && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          // A payload can hold twenty of these buttons, so the accessible name
          // says which resource this one belongs to.
          aria-label={`${open ? 'hide' : 'show'} ${label}, ${lines.length} lines`}
          className="focus-ring flex items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Chevron aria-hidden className="size-3" />
          {open ? 'hide' : 'show'} {label}
          <span aria-hidden className="tabular-nums">
            {lines.length} lines
          </span>
        </button>
      )}
      {open && (
        // tabIndex + a named group for the same reason CodeBlock carries them: a
        // rendered template or a wide json block is a horizontally scrollable
        // region, and without a tab stop it can be panned with a pointer and by
        // no other means (WCAG 2.1.1). A payload holds twenty of these, so the
        // name says which resource this one is - the same reasoning as the
        // collapse button's label above.
        //
        // bg-muted at full strength, not /50: the light ground is cream and
        // --muted is a cream a shade deeper, so half of that difference was a
        // box with no visible edge. The /50 was tuned against a white page.
        <pre
          tabIndex={0}
          role="group"
          aria-label={label}
          className="focus-ring-inset mt-1.5 overflow-x-auto rounded-md bg-muted px-2.5 py-2 font-mono text-2xs leading-relaxed ring-1 ring-foreground/10"
        >
          {language ? (
            <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            body
          )}
        </pre>
      )}
    </div>
  )
}

// One resource in a state payload: its name, the path or url it acts on, the
// fields that decide what it does, and its content when it carries one.
function ResourceRow({ row }: { row: StateRow }) {
  return (
    <li className="space-y-1 px-3 py-2">
      {/* break-all so a templated path under a deep prefix wraps inside the row
          rather than widening the pane. */}
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <code className="break-all text-ui">{row.name}</code>
        {row.detail && (
          <span className="break-all font-mono text-2xs text-muted-foreground">{row.detail}</span>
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
}

// A field name whose value is a script, so it is highlighted as one. Everything
// else is left plain: guessing wrong colours a path like a keyword.
const BASH_FIELDS = new Set(['command', 'run', 'script'])

// Whether a string is better shown as a block than on the label's line. Long
// single-line values (a rendered command, a report) are what a truncating inline
// value hides, and hiding them is the complaint this whole component answers.
const INLINE_VALUE_CHARS = 60

// One key of a payload that is not a desired state: a function's arguments, an
// event's data. Scalars sit beside the name, text and nested values get a block.
function Field({ name, value }: { name: string; value: unknown }) {
  const label = (
    <dt className="shrink-0 break-all font-mono text-2xs text-muted-foreground">{name}</dt>
  )

  if (value === null || value === undefined) {
    return (
      <div className="flex items-baseline justify-between gap-3 px-3 py-2">
        {label}
        <dd className="font-mono text-ui text-muted-foreground">null</dd>
      </div>
    )
  }

  if (typeof value === 'string') {
    const block = value.includes('\n') || value.length > INLINE_VALUE_CHARS
    if (!block) {
      return (
        <div className="flex items-baseline justify-between gap-3 px-3 py-2">
          {label}
          <dd className="break-all font-mono text-ui">{value === '' ? '""' : value}</dd>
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
          <Body body={JSON.stringify(value, null, 2)} language="json" label={name} />
        </dd>
      </div>
    )
  }

  return (
    <div className="flex items-baseline justify-between gap-3 px-3 py-2">
      {label}
      <dd className="break-all font-mono text-ui">{String(value)}</dd>
    </div>
  )
}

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

// Memoised so an absent payload does not hand the work below a fresh `{}` on
// every render: the state view re-tokenises every file it holds.
//
// What the payload is, in one line: a state's size and how it was dispatched,
// or how many fields a function's arguments carry.
export function PayloadView({
  payload,
  className,
}: {
  payload?: Record<string, unknown>
  className?: string
}) {
  const [raw, setRaw] = useState(false)
  const { copied, copy } = useCopyFlash('payload copied')

  const data = useMemo(() => payload ?? {}, [payload])
  const json = useMemo(() => JSON.stringify(data, null, 2), [data])
  const state = desiredState(data)
  const sections = useMemo(() => (state ? buildStateSections(state) : []), [state])
  const jsonHtml = useMemo(() => (raw ? highlightCode(json) : ''), [raw, json])

  const keys = Object.keys(data)
  let summary: string
  if (state) {
    const count = countStateResources(sections)
    summary = [
      `${count} resource${count === 1 ? '' : 's'}`,
      data['test'] === true ? 'dry run' : undefined,
      data['fast'] === true ? 'fast path' : undefined,
    ]
      .filter(Boolean)
      .join(' · ')
  } else {
    summary = keys.length === 0 ? 'empty' : `${keys.length} field${keys.length === 1 ? '' : 's'}`
  }

  const extras = state ? keys.filter((key) => !STATE_KEYS.has(key)) : keys

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10',
        className,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-3 py-2">
        <span className="truncate text-2xs text-muted-foreground">{summary}</span>
        <div className="flex shrink-0 items-center gap-3">
          {/* The write is awaited now, via the shared copyToClipboard: this
              hand-rolled one fired navigator.clipboard?.writeText and set
              `copied` regardless, so on an insecure origin or a denied
              permission the button said "copied" while the rejection went
              unhandled and the clipboard was untouched. Its setTimeout was also
              never cleared, and this pane lives in a dialog an operator closes
              while the tick is still up.
              No static aria-label either - one overrode the visible text, so the
              name stayed "copy payload as json" after the button read "copied"
              and nothing was announced. The toast is the announcement, and it
              reports a failure instead of inventing a success. */}
          <button
            type="button"
            onClick={() => copy(json)}
            className="focus-ring flex items-center gap-1 rounded-sm text-2xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {copied ? (
              <CheckIcon aria-hidden className="size-3" />
            ) : (
              <CopyIcon aria-hidden className="size-3" />
            )}
            {copied ? 'copied' : 'copy'}
            <span className="sr-only"> payload as json</span>
          </button>
          {/* The laid-out view is a reading of the payload; this is the payload.
              Anything the reading gets wrong has to stay one click away. */}
          <button
            type="button"
            aria-pressed={raw}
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

      <div className="min-h-0 flex-1 overflow-auto">
        {raw ? (
          // Deliberately not rendered through CodeBlock: that brings its own
          // chrome bar with its own copy button, and this pane already has one
          // three pixels above it. What it was actually missing is the keyboard
          // affordance CodeBlock argues for at length, so that is what is
          // borrowed - tab stop, named group, inset ring.
          <pre
            tabIndex={0}
            role="group"
            aria-label="payload as json"
            className="focus-ring-inset overflow-x-auto px-3 py-2.5 font-mono text-2xs leading-relaxed"
          >
            <code className="language-json" dangerouslySetInnerHTML={{ __html: jsonHtml }} />
          </pre>
        ) : keys.length === 0 ? (
          <p className="px-3 py-2.5 text-ui text-muted-foreground">no payload</p>
        ) : (
          <>
            {state && (
              <>
                {sections.every((s) => s.rows.length === 0) && (
                  // A converge of an empty state is a real dispatch, and an empty
                  // pane would read as the console having dropped the payload.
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
                            'flex items-center gap-1.5 bg-muted/60 px-3 py-1.5',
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
}
