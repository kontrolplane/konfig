import type { ReactNode } from 'react'
import { InfoIcon, type LucideIcon } from 'lucide-react'
import { Prose } from '@/components/Prose'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { cn } from '@/lib/utils'

// An aside inside the prose: a note, or a security caveat.
//
// Built on ui/alert rather than a bordered div of its own, because "box, icon,
// paragraph" is exactly that primitive's job and this page carried twenty of
// them - the geometry (radius, padding, the icon column, the svg offset) is
// Alert's and drifts if it is retyped here.
//
// What is NOT taken from Alert is its colour. `variant="warning"` would tint
// the seven security callouts amber and `variant="info"` would tint the notes,
// and neither token means what a caveat in a reference document means: warning
// is "this needs attention" and info is "this is in flight", both of them
// states of a fleet rather than the weight of a sentence. Twenty coloured
// boxes down a reading surface also read as twenty alarms. So the surface is
// overridden once, here, to the muted aside the page already used, and the
// security variant earns its weight from a left accent rule instead. The
// primitive has no variant for "security caveat"; if one is added, this is the
// call site to move over. `variant="default"` is bg-card, which is byte-equal
// to bg-background in the light theme, so an un-overridden Alert would render
// as an invisible box there - that is the other reason the override exists.
export function Callout({
  icon: Icon = InfoIcon,
  variant = 'note',
  children,
}: {
  icon?: LucideIcon
  variant?: 'note' | 'security'
  children: ReactNode
}) {
  return (
    <Alert
      className={cn(
        variant === 'security' ? 'border-l-2 border-l-foreground/50 bg-muted/30' : 'bg-muted/40',
      )}
    >
      <Icon aria-hidden className="shrink-0 text-muted-foreground" />
      <AlertDescription>
        {/* The third copy of the code-chip/strong chain this page carried.
            Muted, because a callout is an aside: everything else about how it
            reads comes from Prose. max-w-none because the column around it is
            already the measure - capping again here would inset the callout
            inside its own box.

            This used to also pass `text-ui`, for "one step smaller than the
            body it interrupts", and that class never reached the DOM.
            tailwind-merge's default config does not know `text-ui` is a
            font-size step, so it groups it with the text colours and drops it
            the moment a real colour follows in the same cn() argument -
            `cn('text-ui text-muted-foreground')` returns
            `text-muted-foreground` alone. Prose's own `text-sm` therefore won,
            and has been winning. Removed rather than worked around: the aside
            already reads as one from its surface and its muted colour, and a
            class that does nothing is worse than no class. The same collapse
            silently disables `subtextClass` at every `cn(subtextClass, …)` call
            site in the app, which is a fix for lib/utils.ts, not for here. */}
        <Prose className="max-w-none leading-relaxed text-muted-foreground">{children}</Prose>
      </AlertDescription>
    </Alert>
  )
}
