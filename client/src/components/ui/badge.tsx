import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  // min-h-5 rather than h-5, and no vertical padding: the two together were
  // clipping the text of every badge in the console.
  //
  // The arithmetic, at the 90% root index.css sets. `h-5` is a 18.00px
  // border-box; `py-0.5` takes 3.60px of it, leaving a 14.40px content box; and
  // `text-xs` is a 16.20px line box (--text-xs 0.8125rem x its own
  // 1.125/0.8125 line-height). 16.20 into 14.40 is 1.80px of overflow, and the
  // `overflow-hidden` that masks children to the pill shape hid it - so every
  // status pill, role badge, severity chip and audit action shaved ~0.9px off
  // its ascenders and descenders. Visible on a `g`, a `y`, a `p`, and on the
  // caps of anything `data-verbatim`.
  //
  // Dropping the vertical padding fixes it with *no* change in rendered
  // height: the box stays 18px and the 16.20px line now centres inside it with
  // 0.9px of slack either side. min-h-5 then replaces the fixed height so a
  // badge that is deliberately allowed to wrap (see the audit page's action
  // chips, which set whitespace-normal) grows instead of clipping, rather than
  // every such call site having to override `h-5` as well.
  //
  // outline-none: a badge rendered as a link (`asChild` around an <a>) took the
  // browser's own focus outline *and* the ring below, two indicators stacked.
  // index.css puts a system outline back under forced colours, where the ring's
  // box-shadow is stripped.
  "group/badge inline-flex min-h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-2 text-xs font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
        // Outcome variants. These are konfig's own additions on top of shadcn's
        // set, because a fleet tool reports outcomes constantly: converged clean,
        // drifting, in flight, failed. They now resolve through the --success /
        // --warning / --info tokens in index.css, which is what lets a call site
        // stop hand-writing `text-green-600 dark:text-green-500` and getting the
        // dark variant subtly wrong. Tinted at /10 with a coloured foreground, the
        // same shape as `destructive`, so the four read as one family.
        //
        // The `dark:bg-*/20` bump is the half of that family shape that was
        // missing: `destructive` above carries one, the other three did not, so a
        // 10% tint of an already-light dark-theme token sat about one step off the
        // card and a failed badge was visibly deeper than a healthy one on the
        // same row. /20 on dark keeps every one of the four over 4.5:1 (measured
        // on --card: 5.5 success, 6.1 warning, 4.9 info, 4.6 destructive).
        success:
          "bg-success/10 text-success dark:bg-success/20 [a]:hover:bg-success/20",
        warning:
          "bg-warning/10 text-warning dark:bg-warning/20 [a]:hover:bg-warning/20",
        error:
          "bg-destructive/10 text-destructive dark:bg-destructive/20 [a]:hover:bg-destructive/20",
        // Was byte-identical to `secondary`, so anything mapped to it - a running
        // job, a would-change resource - rendered as neutral grey and said
        // nothing. It carries its own hue now.
        info: "bg-info/10 text-info dark:bg-info/20 [a]:hover:bg-info/20",
      },
      // A badge's geometry, which is a separate question from its colour.
      //
      // The default `pill` is built for one short word: nowrap, centred,
      // overflow-hidden to mask children to the rounded shape. That is right
      // for a status, a role, a severity - and wrong for the thing three
      // different pages needed, which is a key=value context chip holding up to
      // ~72 characters of somebody else's data.
      //
      // Forced through `pill` those chips failed in three different ways in
      // turn, all of them visible in a render: `h-5` clipped the second line to
      // half-height top and bottom; `w-fit` (max-content) sized the chip to a
      // 40-character sha and overran it into the next table column; and once
      // capped, `justify-center` + `overflow-hidden` centred the too-wide line
      // and cut it off at *both* ends. Each call site was patching one of those
      // and discovering the next.
      //
      // `block` answers all three at once: cap the width so it cannot overrun,
      // wrap on real break opportunities, start-align so a wrapped second line
      // reads as prose rather than as centred fragments, and let overflow show
      // rather than hide - for a record like an audit entry, a value that spills
      // is recoverable and a value that is silently cut is not.
      // `wrap-anywhere`, not `break-words`, and that distinction is the whole
      // reason this variant works. A badge is `w-fit`, i.e. fit-content, so it
      // sizes itself from its *min-content* first and only then is the
      // `max-w-full` cap consulted. `overflow-wrap: break-word` does not create
      // break opportunities that count toward min-content - it only breaks a
      // word once the line box is already narrower than it - so min-content
      // stayed the whole unbroken string, fit-content matched it, and the cap
      // never bound. Rendered at a 260px container the pill simply overran it:
      // the text crossed the frame and the background stopped short of its own
      // text. `overflow-wrap: anywhere` is the one value whose breaks do count,
      // so fit-content collapses to the cap and the badge wraps inside it.
      //
      // Two agents found this independently, on the invitations table and on
      // schedules, after this variant shipped claiming to fix exactly the case
      // it did not.
      //
      // The consequence to know at the call site: `anywhere` takes min-content
      // down to one character, so a `block` badge sitting in an auto-layout
      // table column removes that column's floor and the column can collapse -
      // §3.3's failure, arriving from the other direction. A cell holding one
      // needs its own `min-w-*`. That is a floor on the *cell*, never on a
      // child of `RowFill`, whose `max-w-0` clamps a child's contribution to
      // nothing.
      shape: {
        pill: "",
        block:
          "max-w-full justify-start overflow-visible py-0.5 text-left whitespace-normal wrap-anywhere",
      },
    },
    defaultVariants: {
      variant: "default",
      shape: "pill",
    },
  }
)

function Badge({
  className,
  variant = "default",
  shape = "pill",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-shape={shape}
      className={cn(badgeVariants({ variant, shape }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
