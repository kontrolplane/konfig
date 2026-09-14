import { cn } from "@/lib/utils"

// A skeleton is decoration standing in for content that has not arrived, so it
// is hidden from assistive tech by default rather than at each of the ~14 call
// sites that render one. Six grey bars read out as six blank nodes tells an
// operator nothing, and the announcement belongs once per loading surface on a
// role="status" node (see features/agents/components/TestReport.tsx), not once
// per bar. `aria-hidden` sits before the spread so a caller with a real reason
// can still pass `aria-hidden={false}`.
//
// `motion-reduce:animate-none` because index.css only slows `.animate-spin`
// under prefers-reduced-motion, and deliberately only slows rather than stops
// it: a spinner is often the only sign a converge or a git sync is still
// running, so the information has to survive. A skeleton carries no such
// information - the layout it occupies already says "loading" - so for someone
// who asked for less motion the honest answer is a still bar, not a slower
// pulse.
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn(
        "animate-pulse rounded-md bg-muted motion-reduce:animate-none",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
