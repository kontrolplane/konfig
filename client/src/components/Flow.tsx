import type { ComponentType, ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'

// A mechanism strip: what triggers a piece of automation, what decides, and what
// it does, as labelled stages joined by arrows.
//
// The automation objects are the only ones in the console an operator does not
// drive by hand (a reactor fires on somebody else's event, a schedule on the
// clock), so every one of these pages leads with the chain it belongs to rather
// than with a table of its fields. The same component draws the generic chain on
// the section hub and the concrete one on a detail page, so "this is what a
// reactor is" and "this is what *this* reactor does" are visibly the same shape.

export type FlowStage = {
  label: ReactNode
  // The example or qualifier that makes the stage concrete ("category.event",
  // "beacon.service_down"), rendered muted beside the label.
  hint?: ReactNode
  icon?: ComponentType<{ className?: string }>
  // The stage that is the object being described, as opposed to the context
  // either side of it.
  subject?: boolean
  // Where a neighbouring stage lives, when it is an object of its own. The chain
  // is often the first place an operator meets the thing next to what they came
  // for (a profile that includes this module, the values a document reads), so
  // the stage is the way there rather than something to go and search for.
  to?: LinkProps['to']
  params?: LinkProps['params']
}

export function Flow({ stages, className }: { stages: FlowStage[]; className?: string }) {
  return (
    // An ordered list: the sequence is the meaning, and the arrows between the
    // stages are decoration a screen reader should not have to read out.
    <ol className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs', className)}>
      {stages.map((stage, i) => {
        const body = (
          <>
            {stage.icon && (
              <stage.icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 truncate">{stage.label}</span>
            {stage.hint && (
              <span className="min-w-0 truncate font-normal text-muted-foreground">
                {stage.hint}
              </span>
            )}
          </>
        )

        const className = cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1',
          stage.subject
            ? 'border-foreground/20 bg-muted/60 font-medium'
            : 'border-border/60 bg-muted/20',
          stage.to &&
            'outline-none transition-colors hover:border-foreground/20 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring',
        )

        return (
          <li key={i} className="flex min-w-0 items-center gap-1.5">
            {i > 0 && (
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground/50" />
            )}
            {stage.to ? (
              <Link to={stage.to} params={stage.params} className={className}>
                {body}
              </Link>
            ) : (
              <span className={className}>{body}</span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

// The panel a Flow sits in: the chain, then the prose that says what the chain
// means and where the fine print lives. Dashed rather than solid so it reads as
// explanation rather than as another card of data.
export function FlowPanel({
  stages,
  children,
  className,
}: {
  stages: FlowStage[]
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('rounded-xl border border-dashed border-border bg-muted/20 p-4', className)}>
      <Flow stages={stages} />
      {children && (
        <div className="mt-3 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
          {children}
        </div>
      )}
    </div>
  )
}
