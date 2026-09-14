import { useMemo, useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { labelClass } from '@/components/typography'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'

// Code as a crafted editor pane: a chrome bar carrying the language and a copy
// affordance, over highlighted tokens (src/lib/highlight.ts; tokens and the
// surface are themed in index.css so they track light/dark).
//
// Shared by the documentation samples and the config documents (a profile's or
// module's HCL, a reactor's or schedule's args), so a document reads the same
// wherever the console shows one.

// Past this many characters the document is rendered as plain text instead of
// being highlighted. The highlighter is a naive linear scan that runs up to
// eight regexes per token (lib/highlight.ts says so), and it emits roughly four
// DOM nodes per token - so a large synced file turned a page render into a
// visible stall and a span-per-word DOM. Dropping the colours is the part that
// is safe to lose; every byte of the document is still rendered, which is the
// opposite trade from truncating the text an operator came to read.
const HIGHLIGHT_LIMIT = 100_000

export function CodeBlock({
  code,
  language = 'hcl',
  className,
}: {
  code: string
  language?: CodeLanguage
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  // null means "too large to highlight", which is a different branch below
  // rather than an empty string: an empty document highlights to '' legitimately.
  const highlighted = useMemo(
    () => (code.length > HIGHLIGHT_LIMIT ? null : highlightCode(code, language)),
    [code, language],
  )

  // The clipboard write can be refused - a non-secure context has no
  // navigator.clipboard at all, and a denied permission rejects - and the
  // previous version fired it unawaited and flipped the label to "copied"
  // regardless. Reporting a copy that did not happen is the one thing this
  // control must not do: the operator walks away and pastes the last thing they
  // actually copied into a terminal.
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      toast.error('could not copy to clipboard')
    }
  }

  return (
    <figure
      className={cn(
        'overflow-hidden rounded-xl border border-code-border bg-code shadow-sm',
        className,
      )}
    >
      <figcaption className="flex items-center justify-between gap-2 border-b border-code-border px-4 py-2">
        <span className={labelClass}>{language}</span>
        <button
          type="button"
          aria-label="copy code"
          onClick={copy}
          className="focus-ring flex items-center gap-1.5 rounded-sm font-mono text-2xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {copied ? (
            <CheckIcon aria-hidden className="size-3.5" />
          ) : (
            <CopyIcon aria-hidden className="size-3.5" />
          )}
          {copied ? 'copied' : 'copy'}
        </button>
        {/* The button's accessible name is fixed at "copy code", so the label
            swapping to "copied" is invisible to a screen reader - aria-label
            wins over the content. This node is always in the tree and only its
            text changes, which is what makes role="status" announce at all. */}
        <span role="status" className="sr-only">
          {copied ? 'code copied to the clipboard' : ''}
        </span>
      </figcaption>
      {/* tabIndex so the pane can be panned from the keyboard. A sample wider
          than its column is a scrollable region, and without a tab stop it
          could only be reached with a pointer (WCAG 2.1.1) - which affects
          every config document the console renders, not just the docs page. */}
      <pre
        tabIndex={0}
        role="region"
        aria-label={`${language} code sample`}
        className="focus-ring-inset overflow-x-auto px-4 py-3.5 text-ui leading-6"
      >
        {highlighted === null ? (
          // Rendered as a React child, not through dangerouslySetInnerHTML:
          // this branch has no highlighter in front of it to escape the
          // document, and a config file that happens to contain markup must not
          // become markup.
          <code className={`language-${language}`}>{code}</code>
        ) : (
          <code
            className={`language-${language}`}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        )}
      </pre>
    </figure>
  )
}
