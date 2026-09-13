import type { ComponentType, ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowRight, BookOpen } from 'lucide-react'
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
    <ol className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-2 text-ui', className)}>
      {stages.map((stage, i) => {
        const body = (
          <>
            {stage.icon && (
              <stage.icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {/* Not truncated. The <ol> and the <li> already wrap, so a long
                chip takes two lines instead of losing its words - and a stage
                that reads "lifecycle, job returns, state…" on a narrow window
                defeats the entire point of a panel whose job is teaching the
                mechanism to someone who does not know it yet. There was no
                tooltip and no title behind the clip, so the words were simply
                gone. */}
            <span className="min-w-0">{stage.label}</span>
            {stage.hint && (
              <span className="min-w-0 font-normal text-muted-foreground">{stage.hint}</span>
            )}
          </>
        )

        const className = cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1',
          stage.subject
            ? 'border-foreground/20 bg-muted/60 font-medium'
            : 'border-border/60 bg-muted/20',
          stage.to && 'focus-ring transition-colors hover:border-foreground/20 hover:bg-muted/60',
        )

        return (
          // The arrow trails its stage rather than leading the next one. Both
          // draw the same strip on one line, but this chain wraps on a narrow
          // window and on the longer subjects, and a leading arrow wraps *with*
          // the stage it points at - so the second line opened with a floating
          // arrow and the chips no longer lined up with the first line's left
          // edge. Trailing, the break lands after the arrow: the line ends
          // pointing onward, which is what the wrap means.
          <li key={i} className="flex min-w-0 items-center gap-1.5">
            {stage.to ? (
              <Link to={stage.to} params={stage.params} className={className}>
                {body}
              </Link>
            ) : (
              <span className={className}>{body}</span>
            )}
            {i < stages.length - 1 && (
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground/50" />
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
//
// `docs` is the id of the documentation section that carries the fine print. It
// lives here rather than at each call site because every one of these panels
// wants the same trailing link, and six hand-written copies of an anchor into
// the docs page is six chances for one of them to point at a section that has
// since been renamed.
export function FlowPanel({
  stages,
  children,
  docs,
  className,
}: {
  stages: FlowStage[]
  children?: ReactNode
  docs?: string
  className?: string
}) {
  return (
    <div className={cn('rounded-xl border border-dashed border-border bg-muted/20 p-4', className)}>
      <Flow stages={stages} />
      {(children || docs) && (
        // Deliberately uncapped: the prose runs the full width of the panel so
        // the dashed box does not frame a paragraph that stops half way across
        // it. That buys a long line on a wide monitor, which is the trade taken
        // here knowingly.
        <div className="mt-3 text-ui leading-relaxed text-muted-foreground">
          {children}
          {docs && (
            // The reference sits on its own line against the right edge rather
            // than trailing the last sentence: at full width the end of the
            // prose lands somewhere different on every page, so an inline link
            // had no consistent place to be looked for. Pinned to the corner it
            // is in the same spot on all of them.
            <div className="mt-2 flex justify-end">
              <Link
                to="/documentation"
                hash={docs}
                className="prose-link inline-flex items-center gap-1 whitespace-nowrap"
              >
                <BookOpen aria-hidden className="size-3.5" />
                documentation
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// A chain table's entry: the strip, the paragraph under it, and the
// documentation section carrying the fine print.
export type Chain = {
  stages: FlowStage[]
  detail: ReactNode
  docs: string
}

// ConfigFlow and FleetFlow were the same eight lines of wrapper over two chain
// tables - `const chain = chains[subject]` and a FlowPanel around a paragraph -
// and the one structural difference between them was that ConfigFlow had no
// `docs` field, so its three subjects were pinned to a single hardcoded anchor.
// Making the wrapper a function of the table removes both: a section flow is now
// its chain table and one call, and the anchor is per-subject by construction.
export function chainPanel<Subject extends string>(chains: Record<Subject, Chain>) {
  return function ChainPanel({ subject, className }: { subject: Subject; className?: string }) {
    const chain = chains[subject]

    return (
      <FlowPanel stages={chain.stages} docs={chain.docs} className={className}>
        <p>{chain.detail}</p>
      </FlowPanel>
    )
  }
}
