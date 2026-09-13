import lockupSvg from '@/brand/logo/lockup.svg?raw'
import markSvg from '@/brand/logo/mark.svg?raw'
import { cn } from '@/lib/utils'

// konfig's lockup: the kontrolplane mark plus konfig's own lowercase mono
// wordtext.
//
// The mark is the brandbook's `currentColor` master, inlined rather than
// fetched as an <img> so it inherits `color` from whatever it sits on - navy
// ink on the cream page, cream on the navy plate, one file and no filter.
//
// It replaces a white PNG of the *retired* three-bar mark that was turned black
// by `invert` for the light theme. That trick only worked because the light
// ground was oklch(1 0 0): the brand's light ground is cream #F4E8C1, and
// inverting a white PNG onto cream produces pure black, which is not one of the
// two inks. The correctness is structural now rather than conditional - every
// surface this sits on defines its foreground as one of the two inks.
//
// Sized in `em` so the whole lockup scales with the caller's text-* class. The
// PNG was `h-5`, a fixed 1.25rem, so on the login page (text-3xl) the mark
// rendered at a third of the height of the word beside it.
//
// The wordtext is deliberately text and not the brand's wordmark.svg: that file
// spells "kontrolplane". This console is konfig.

type LogoVariant = 'lockup' | 'mark' | 'wordmark'

function Mark() {
  // aria-hidden hides the master's own <title>kontrolplane</title> along with
  // the artwork; the accessible name comes from the wordtext beside it, or from
  // the aria-label on the mark-only variant.
  return (
    <span
      aria-hidden
      className="inline-block h-[1.15em] shrink-0 [&>svg]:block [&>svg]:h-full [&>svg]:w-auto"
      dangerouslySetInnerHTML={{ __html: markSvg }}
    />
  )
}

export function Logo({
  variant = 'lockup',
  className,
}: {
  variant?: LogoVariant
  className?: string
}) {
  if (variant === 'mark') {
    return (
      <span role="img" aria-label="konfig" className={cn('inline-flex items-center', className)}>
        <Mark />
      </span>
    )
  }

  return (
    <span className={cn('inline-flex items-center gap-2 font-mono tracking-tight', className)}>
      {variant === 'lockup' && <Mark />}
      konfig
    </span>
  )
}

// The kontrolplane lockup, for a surface that attributes the product to the
// organisation rather than naming the product - an about panel, a login footer.
// Not the console's own logo: this one spells "kontrolplane".
export function KontrolplaneLockup({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="kontrolplane"
      className={cn(
        'inline-block h-[1.15em] [&>svg]:block [&>svg]:h-full [&>svg]:w-auto',
        className,
      )}
      dangerouslySetInnerHTML={{ __html: lockupSvg }}
    />
  )
}
