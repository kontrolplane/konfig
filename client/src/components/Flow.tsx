import type { ComponentType, ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowRight, ArrowUpRight, BookOpen } from 'lucide-react'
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

export function Flow({
  stages,
  label,
  className,
}: {
  stages: FlowStage[]
  // What the chain says, in one short line, as the list's accessible name. A
  // diagram is the one place a picture carries the information, and without a
  // name this one announces as "list, 4 items" - true, and useless. Optional
  // because the panel is also used for one-off chains built inline on a detail
  // page, where the surrounding heading has already said what it is.
  label?: string
  className?: string
}) {
  return (
    // An ordered list: the sequence is the meaning, and the arrows between the
    // stages are decoration a screen reader should not have to read out.
    //
    // role="list" is not redundant. Tailwind's preflight sets `list-style: none`
    // on every ol, and Safari drops list semantics entirely from a list styled
    // that way - so on the one browser that does it, the element carrying the
    // whole mechanism stopped being a list at all. The explicit role puts it
    // back without restoring the markers.
    <ol
      role="list"
      aria-label={label}
      className={cn(
        // Stacked below sm, a strip from sm up. The strip on its own already
        // wrapped, which kept every stage on screen, but a wrapped stage is
        // still competing for one line's width: the longest hints in the console
        // ("reports facts, converges on its own interval") truncated to an
        // ellipsis on a 375px phone, so the stage that needed the most words was
        // the one that lost them. Stacked, each stage owns the full width and
        // wraps its text instead of dropping it.
        'flex flex-col items-start gap-2 text-ui',
        'sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-1.5 sm:gap-y-2',
        className,
      )}
    >
      {stages.map((stage, i) => {
        const body = (
          <>
            {stage.icon && (
              <stage.icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {/* Label over hint when stacked, side by side in the strip. Beside
                each other in a full-width chip the two wrap into each other and
                it stops being clear which half is the qualifier. */}
            {/* No min-w-0 and no truncate, and that is the correction rather
                than the original intent.
                `flex-wrap` on the strip moves a whole stage to the next line,
                but it does nothing to stop a stage *shrinking* - and `min-w-0`
                removed the automatic min-content floor that would have forced
                the wrap, so the row shrank the chips instead and `sm:truncate`
                cut their text. Rendered at a 400px container the first stage
                read `age…` in place of "agent", and the longest hint became
                "reports facts, converges on its inter…".
                These are labels the console wrote, not data: four short nouns
                and a qualifier. A label that cannot be read is worse than a
                chain that takes two lines, so the label is nowrap and the hint
                wraps, both keep their min-content, and the strip wraps stages
                the way it was already built to. */}
            <span className="flex flex-col items-start sm:flex-row sm:items-center sm:gap-1.5">
              {/* The label is nowrap and carries no `min-w-0`; the hint is what
                  yields. Both halves of that were established by render, and the
                  second one by getting it wrong first.
                  `wrap-anywhere` on the label looked like the way to let a
                  pathological label wrap instead of escaping the panel. It
                  re-broke the original bug in a new place: the label and the hint
                  are siblings in one row, so the long hint squeezes the chip, and
                  `anywhere` had taken the label's min-content to one character -
                  so flex shrank the *label* rather than wrapping anything, and
                  "agent" rendered as `age / nt`. Flex only moves whole stages to
                  a new line when an item does not fit at its base size; within a
                  line it shrinks whatever has the lowest floor.
                  So the label keeps a real min-content floor and never breaks,
                  and `min-w-0` moves to the hint, which is prose and can wrap.
                  A label is short copy the console wrote; data belongs in `hint`.
                  An 80-character label will still overrun, and that is a call
                  site passing an identifier where a noun goes - reactors did
                  exactly that with `webhook <url>` - not something this element
                  can absorb without giving up the short-label guarantee.
                  The hint is `wrap-anywhere`, not `break-words`, for the reason
                  that keeps recurring: `break-word` breaks only where it already
                  can, so on a url it took the one hyphen it found and left a
                  first line still wider than the chip - the text ran past the
                  chip's own border. `anywhere` breaks at spaces first and splits
                  a token only when that token alone will not fit, so prose hints
                  are unaffected and a url is contained. */}
              <span className="whitespace-nowrap">{stage.label}</span>
              {stage.hint && (
                <span className="min-w-0 wrap-anywhere font-normal text-muted-foreground">
                  {stage.hint}
                </span>
              )}
            </span>
            {/* Which of these four boxes can be clicked was answerable only by
                hovering one: the linked and unlinked stages are the same chip,
                and the link's only tell was a hover colour. A glyph says it
                without a mouse, and without underlining a chip that is a box
                rather than a word in a sentence. */}
            {stage.to && (
              <ArrowUpRight aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
            )}
          </>
        )

        const className = cn(
          // w-full when stacked so the chips read as a column of rows rather
          // than a ragged edge, and so the text inside has a width to wrap into.
          'inline-flex w-full min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1 sm:w-auto',
          stage.subject
            ? 'border-foreground/20 bg-muted/60 font-medium'
            : 'border-border/60 bg-muted/20',
          stage.to && 'focus-ring transition-colors hover:border-foreground/20 hover:bg-muted/60',
        )

        // The subject stage - the object this page is about - was drawn with a
        // stronger border and a deeper fill and nothing else, so which of the
        // four stages the page was actually describing did not survive being
        // read out. aria-current="step" is the sequence equivalent of the
        // aria-current="page" the automation nav already uses. The font-medium
        // stays: weight is a second, non-colour carrier for the same fact.
        const current = stage.subject ? ('step' as const) : undefined

        return (
          // The arrow trails its stage rather than leading the next one. Both
          // draw the same strip on one line, but this chain wraps on a narrow
          // window and on the longer subjects, and a leading arrow wraps *with*
          // the stage it points at - so the second line opened with a floating
          // arrow and the chips no longer lined up with the first line's left
          // edge. Trailing, the break lands after the arrow: the line ends
          // pointing onward, which is what the wrap means.
          //
          // Keyed by index: a stage's identity here *is* its position in the
          // sequence, the arrays are fixed-length per subject and never
          // reordered, and a label is a ReactNode with no id to key on.
          <li
            key={i}
            className="flex w-full min-w-0 flex-col items-start gap-1 sm:w-auto sm:flex-row sm:items-center sm:gap-1.5"
          >
            {stage.to ? (
              <Link
                to={stage.to}
                params={stage.params}
                aria-current={current}
                className={className}
              >
                {body}
              </Link>
            ) : (
              <span aria-current={current} className={className}>
                {body}
              </span>
            )}
            {i < stages.length - 1 && (
              // One arrow, rotated, rather than an ArrowRight and an ArrowDown
              // behind `sm:hidden` / `hidden sm:block`: two icons is two things
              // to keep in step, and the count of arrows in the markup is what
              // Flow.test.tsx pins to the count of stages.
              <ArrowRight
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground/70 max-sm:ml-3 max-sm:rotate-90"
              />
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
  label,
  children,
  docs,
  className,
}: {
  stages: FlowStage[]
  label?: string
  children?: ReactNode
  docs?: string
  className?: string
}) {
  return (
    <div className={cn('rounded-xl border border-dashed border-border bg-muted/20 p-4', className)}>
      <Flow stages={stages} label={label} />
      {children && (
        // max-w-3xl, the measure a page description gets. This was deliberately
        // uncapped, on the reasoning that a paragraph stopping half way across
        // the dashed box looks unfinished - but the panel is as wide as the
        // console, and on a 2560px monitor the trade bought a 300-character
        // single line, which is the one reading nobody can follow. The shell's
        // own note in components/Layout.tsx already documented this panel as
        // capping at max-w-3xl; now it does.
        <div className="mt-3 max-w-3xl text-ui leading-relaxed text-muted-foreground">
          {children}
        </div>
      )}
      {docs && (
        // The reference sits on its own line against the right edge rather than
        // trailing the last sentence: at full width the end of the prose lands
        // somewhere different on every page, so an inline link had no consistent
        // place to be looked for. Pinned to the corner it is in the same spot on
        // all of them - and outside the capped prose above, so capping the
        // measure did not move the link off the panel's edge.
        <div className={cn('flex justify-end', children ? 'mt-2' : 'mt-3')}>
          <Link
            to="/documentation"
            hash={docs}
            className="prose-link inline-flex items-center gap-1 whitespace-nowrap text-ui text-muted-foreground"
          >
            <BookOpen aria-hidden className="size-3.5" />
            documentation
          </Link>
        </div>
      )}
    </div>
  )
}

// One explained mechanism: the chain, the paragraph under it, the documentation
// anchor, and the line that names the whole thing for a screen reader.
//
// ConfigFlow and FleetFlow are the same component twice - a record keyed by
// which page is asking, and a three-line wrapper that looks the answer up and
// hands it to FlowPanel wrapped in a <p>. They had drifted once already (the
// inline link in their captions is what `prose-link` in index.css was created
// for, after it had been typed out fourteen times across the two of them), so
// the shape they share lives here and each of them is now only its own copy.
export type FlowChain = {
  // See Flow's `label`. Required here, unlike on the panel: these are the
  // console's teaching diagrams, and a diagram with no text path is the gap
  // this type exists to close.
  label: string
  stages: FlowStage[]
  detail: ReactNode
  // The documentation anchor, when this chain has one of its own. A family of
  // chains explained by a single section (the three configuration objects are
  // all documented under "targeting") passes it once to FlowChainPanel instead
  // of repeating the same id on every member, where a rename would have to find
  // all of them.
  docs?: string
}

export function FlowChainPanel({
  chain,
  docs,
  className,
}: {
  chain: FlowChain
  docs?: string
  className?: string
}) {
  return (
    <FlowPanel
      stages={chain.stages}
      label={chain.label}
      docs={chain.docs ?? docs}
      className={className}
    >
      <p>{chain.detail}</p>
    </FlowPanel>
  )
}
