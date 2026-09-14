import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// shadcn's alert, absent from the console until now - which is why the git
// error on the source page and the plan error beside it were the same
// hand-typed `rounded-* border-destructive/30 bg-destructive/5` block with
// different radii and padding, and why a failed mutation surfaced three
// different ways depending on which page it happened on.
//
// `role` is deliberately left to the caller: an alert that is already on screen
// describing static state wants no role, while one that appears in response to
// an action the operator just took wants role="alert" so it is announced.
const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-1 rounded-xl border px-4 py-3 text-sm has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground border-border",
        destructive:
          "border-destructive/30 bg-destructive/5 text-destructive [&>svg]:text-destructive",
        warning:
          "border-warning/30 bg-warning/5 text-warning [&>svg]:text-warning",
        info: "border-info/30 bg-info/5 text-info [&>svg]:text-info",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        // No `opacity-90`. The description is the sentence that says what failed,
        // and on a tinted alert it inherits the variant's colour, so dimming it
        // to 90% over that variant's own /5 wash put every coloured alert's body
        // copy under 4.5:1 in the light theme (destructive 4.15, warning 4.02,
        // info 4.37 - measured; without it, 4.36 / 4.83 / 5.20). The hierarchy
        // against AlertTitle is carried by weight and the text-ui step instead,
        // which does not cost contrast.
        "col-start-2 grid justify-items-start gap-1 text-ui [&_p]:leading-relaxed",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription }
