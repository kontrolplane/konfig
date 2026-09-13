import type { ReactNode } from 'react'
import { InfoIcon, ShieldCheckIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

// An aside inside the reference: a note, or a security caveat.
//
// It used to hand-build the box - `flex gap-3 rounded-lg border px-4 py-3`, a
// leading icon, a body - which is components/ui/alert.tsx with a different
// radius. Same padding to the byte, same icon-plus-body layout (Alert does it
// as a grid, `has-[>svg]:grid-cols-[…]`, rather than with flex), and Alert was
// already in the repo as a cva with variants. So the 20 callouts on this page
// render the primitive now instead of a copy of it that had drifted.
//
// The security variant is `warning` rather than the treatment it carried
// before: a 2px `border-l-foreground/50` rule and `bg-muted/30` against the
// note's `bg-muted/40`. Those two backgrounds are indistinguishable, the rule
// is a hairline, and the ShieldCheckIcon that was meant to carry the rest of it
// is aria-hidden - so the seven safety-critical callouts on this page had no
// accessible signal at all and barely a visual one. The named title says
// "security" in both channels, and --warning is contrast-tuned against its own
// tint (see src/brand/app.css), which is exactly the ground it is drawn on.
//
// The icon follows the variant rather than being passed in: every one of the
// seven security callouts passed `icon={ShieldCheckIcon}` by hand, which is a
// prop that only ever had one correct value per variant.
export function Callout({
  variant = 'note',
  children,
}: {
  variant?: 'note' | 'security'
  children: ReactNode
}) {
  const security = variant === 'security'
  const Icon = security ? ShieldCheckIcon : InfoIcon

  return (
    <Alert variant={security ? 'warning' : 'default'}>
      <Icon aria-hidden />
      {security ? <AlertTitle>security</AlertTitle> : null}
      {/* No Prose wrapper: a callout is rendered inside the section's Prose, so
          the code chips, links and strongs inside it are already styled by it.
          The wrapper existed to make the body one step smaller and muted, which
          is what AlertDescription does. */}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}
