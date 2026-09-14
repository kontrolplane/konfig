import { useMemo, useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'

// Code as a crafted editor pane: a chrome bar carrying the language and a copy
// affordance, over highlighted tokens (src/lib/highlight.ts; tokens and the
// surface are themed in index.css so they track light/dark).
//
// Shared by the documentation samples and the config documents (a profile's or
// module's HCL, a reactor's or schedule's args), so a document reads the same
// wherever the console shows one.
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
  const html = useMemo(() => highlightCode(code, language), [code, language])

  return (
    <figure
      className={cn(
        'overflow-hidden rounded-xl border border-code-border bg-code shadow-sm',
        className,
      )}
    >
      <figcaption className="flex items-center justify-between border-b border-code-border px-4 py-2">
        <span className="font-mono text-2xs font-medium text-muted-foreground">{language}</span>
        <button
          type="button"
          aria-label="copy code"
          onClick={() => {
            navigator.clipboard?.writeText(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
          className="focus-ring flex items-center gap-1.5 rounded-sm font-mono text-2xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {copied ? 'copied' : 'copy'}
        </button>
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
        <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </figure>
  )
}
