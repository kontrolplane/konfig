import { useMemo, useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { cn, useCopyFlash } from '@/lib/utils'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'

// Code as a crafted editor pane: a chrome bar carrying the language and a copy
// affordance, over highlighted tokens (src/lib/highlight.ts; tokens and the
// surface are themed in index.css so they track light/dark).
//
// Shared by the documentation samples and the config documents (a profile's or
// module's HCL, a reactor's or schedule's args), so a document reads the same
// wherever the console shows one.

// Below this many lines a `maxHeight` is ignored and no collapse is offered: a
// twelve-line document boxed inside a scroll pane with a "show all" control
// reads as something being withheld, when the whole thing is already on screen.
// Roughly what 32rem of leading-6 shows at the console's 90% root.
const CAPPED_LINES = 20

export function CodeBlock({
  code,
  language = 'hcl',
  className,
  // A cap for a document rather than a sample. A 400-line profile rendered at
  // its natural height pushes everything below it off the page, with no way
  // back short of scrolling past all of it; capped, the pane scrolls inside
  // itself and the figcaption offers the full height when it is wanted.
  maxHeight,
  // For the config documents: a controlplane parse error names a line, and
  // counting to 142 by hand is the alternative. Off for the documentation
  // samples, where the numbers would be ink with nothing to point at.
  lineNumbers = false,
}: {
  code: string
  language?: CodeLanguage
  className?: string
  maxHeight?: string
  lineNumbers?: boolean
}) {
  const { copied, copy } = useCopyFlash()
  const [expanded, setExpanded] = useState(false)
  const html = useMemo(() => highlightCode(code, language), [code, language])
  const lines = useMemo(() => code.split('\n'), [code])

  const capped = maxHeight !== undefined && lines.length > CAPPED_LINES

  return (
    <figure
      className={cn(
        'overflow-hidden rounded-xl border border-code-border bg-code shadow-sm',
        className,
      )}
    >
      <figcaption className="flex items-center justify-between gap-4 border-b border-code-border px-4 py-2">
        <span className="font-mono text-2xs font-medium text-muted-foreground">{language}</span>
        <div className="flex items-center gap-4">
          {capped && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
              className="focus-ring rounded-sm font-mono text-2xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {expanded ? 'collapse' : `show all ${lines.length} lines`}
            </button>
          )}
          {/* No static aria-label: one overrode the visible text, so the name
              stayed "copy code" after the button had flipped to "copied" and
              nothing was announced. The visible word is the name now, with the
              sr-only tail keeping the 31 buttons on the documentation page
              distinguishable from each other; copyToClipboard's toast is what
              actually announces the outcome, and it reports a failed write
              instead of claiming a copy that never happened. */}
          <button
            type="button"
            onClick={() => copy(code)}
            className="focus-ring flex items-center gap-1.5 rounded-sm font-mono text-2xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {copied ? (
              <CheckIcon aria-hidden className="size-3.5" />
            ) : (
              <CopyIcon aria-hidden className="size-3.5" />
            )}
            {copied ? 'copied' : 'copy'}
            <span className="sr-only"> {language} code sample</span>
          </button>
        </div>
      </figcaption>
      {/* The vertical scroll is on this wrapper and the horizontal one on the
          <pre> inside it, so the gutter - which sits outside the <pre> - moves
          with the code down the page but stays put while the code pans
          sideways, which is what a line number is for. */}
      <div
        className={cn(capped && !expanded && 'overflow-y-auto')}
        style={capped && !expanded ? { maxHeight } : undefined}
      >
        <div className="flex">
          {lineNumbers && (
            // Numbered off the raw source rather than the highlighted markup: a
            // token can span a newline (a multi-line string in a rendered
            // document), so splitting the html per line would mis-count exactly
            // the documents this exists for.
            <ol
              aria-hidden
              className="shrink-0 select-none border-r border-code-border py-3.5 pl-4 pr-3 text-right font-mono text-ui leading-6 tabular-nums text-muted-foreground/50"
            >
              {lines.map((_, i) => (
                <li key={i}>{i + 1}</li>
              ))}
            </ol>
          )}
          {/* tabIndex so the pane can be panned from the keyboard. A sample wider
              than its column is a scrollable region, and without a tab stop it
              could only be reached with a pointer (WCAG 2.1.1) - which affects
              every config document the console renders, not just the docs page.
              role="group" rather than "region": a region is a landmark, and the
              documentation page renders 31 of these, so the landmark list came
              out as a dozen identical "hcl code sample" entries and landmark
              navigation was useless on the one page it would have helped most.
              A group keeps the name and the scrollable-region semantics without
              adding a landmark. */}
          <pre
            tabIndex={0}
            role="group"
            aria-label={`${language} code sample`}
            className={cn(
              'focus-ring-inset min-w-0 flex-1 overflow-x-auto py-3.5 text-ui leading-6',
              lineNumbers ? 'pl-3 pr-4' : 'px-4',
            )}
          >
            <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
          </pre>
        </div>
      </div>
    </figure>
  )
}
