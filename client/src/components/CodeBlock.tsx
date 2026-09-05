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
  const html = useMemo(() => highlightCode(code), [code])

  return (
    <figure
      className={cn(
        'overflow-hidden rounded-xl border border-[var(--code-border)] bg-[var(--code)] shadow-sm',
        className,
      )}
    >
      <figcaption className="flex items-center justify-between border-b border-[var(--code-border)] px-4 py-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {language}
        </span>
        <button
          type="button"
          aria-label="copy code"
          onClick={() => {
            navigator.clipboard?.writeText(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
          className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {copied ? 'copied' : 'copy'}
        </button>
      </figcaption>
      <pre className="overflow-x-auto px-4 py-3.5 text-[12.5px] leading-6">
        <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </figure>
  )
}
