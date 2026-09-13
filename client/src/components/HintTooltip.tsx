import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// A value that carries an explanation on hover: a truncated id, a "+2 more"
// count, a badge whose meaning is not in its label.
//
// Eight call sites rendered this as `<span tabIndex={0}>` inside a
// `TooltipTrigger asChild`, which had three problems at once. A focusable span
// has no role, so assistive tech announced a bare "0". The tab stop carried
// nothing at all for anyone who had turned tooltips off, because ui/tooltip.tsx
// forces those closed. And inside a RowLink, List.tsx's click guard only
// excludes `a,button,input` - so clicking the "+2" navigated to the row's
// destination instead of doing nothing.
//
// A real button fixes all three: Radix gives it the trigger semantics, it is a
// legitimate tab stop, and the row's guard already skips buttons.
//
// `hint` is also rendered sr-only so the meaning survives the tooltip being
// switched off, which is the whole reason the preference is safe to offer.
export function HintTooltip({
  hint,
  children,
  className,
  contentClassName,
  underline = true,
  passthrough = false,
  verbatim = false,
}: {
  hint: ReactNode
  children: ReactNode
  className?: string
  // For a hint long enough to need wrapping control on the panel itself, rather
  // than a span smuggled inside `hint`.
  contentClassName?: string
  // Off for a trigger that already reads as interactive (a badge, an icon).
  underline?: boolean
  // Whether the trigger and the panel hold data somebody else owns.
  //
  // index.css lowercases the console's chrome as a brand-voice decision, and
  // both `button` and `[data-slot='tooltip-content']` are in that selector list
  // - so a hint carrying a hostname, a sha, a package version or an error
  // string off a host was being rewritten on its way to the reader. That is the
  // exact failure the rule's own comment says must not happen: the voice is
  // ours, the data is not. Stamping both copies, because the value appears in
  // the trigger, in the sr-only tail and in the panel.
  verbatim?: boolean
  // Whether a click should fall through to the row underneath.
  //
  // Default false is right for a hint attached to a small piece of a row - a
  // "+2 more" count, an issues badge - where clicking the hint and being
  // navigated somewhere is a surprise. But a hint that wraps a row's *main*
  // content (the event feed's detail column, the widest cell in the row) would
  // then swallow the click that opens the row, because RowLink's guard skips
  // anything inside a button. Marked triggers are exempted from that guard, so
  // the cell keeps both its tooltip and its click.
  passthrough?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-verbatim={verbatim ? '' : undefined}
          data-hint-passthrough={passthrough ? '' : undefined}
          className={cn(
            'focus-ring cursor-default rounded-sm text-left',
            underline && 'underline decoration-dotted underline-offset-4',
            passthrough && 'cursor-pointer',
            className,
          )}
        >
          {children}
          {/* Skipped when the hint IS the visible content - two call sites pass
              the same value as both, and the tail turned "3 changed" into
              "3 changed (3 changed)" for a screen reader. */}
          {hint !== children && <span className="sr-only"> ({hint})</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent data-verbatim={verbatim ? '' : undefined} className={contentClassName}>
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
