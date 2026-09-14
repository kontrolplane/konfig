import lockupSvg from '@/brand/logo/lockup.svg?raw'
import markSvg from '@/brand/logo/mark.svg?raw'
import { cn } from '@/lib/utils'

// konfig's lockup: the kontrolplane mark plus konfig's own lowercase mono
// wordtext.
//
// The mark is the brandbook's `currentColor` master, inlined rather than
// fetched as an <img> so it inherits `color` from whatever it sits on - one
// file, both themes, no filter.
//
// It replaces a white PNG of the *retired* three-bar mark that was turned black
// by `invert` for the light theme. That worked, but only for as long as every
// ground it landed on stayed near-white: `invert` maps the asset, not the
// surface, so it produces black regardless of what is behind it. Inheriting
// `currentColor` makes the mark whatever the surface already declares its
// foreground to be, which is correct on any ground rather than on a white one.
//
// Sized in `em` so the whole lockup scales with the caller's text-* class. The
// PNG was `h-5`, a fixed 1.25rem, so on the login page (text-3xl) the mark
// rendered at a third of the height of the word beside it.
//
// The wordtext is deliberately text and not the brand's wordmark.svg: that file
// spells "kontrolplane". This console is konfig.

export type LogoVariant = 'lockup' | 'mark' | 'wordmark'

// The artwork's height, as one value rather than two.
//
// It is an arbitrary value, which §3 of the console standard bans, and it stays
// one deliberately: the whole point is that the mark scales with the caller's
// `text-*` class, and Tailwind's `h-*` scale is rem-based, so no step on it can
// express "1.15 times the current font size". The PNG this replaced was a fixed
// h-5, which is exactly the bug - on the login page (text-3xl) the mark
// rendered at a third of the height of the word beside it. Written once here
// instead of twice inline, because a value needed twice is a token; the token
// belongs in index.css's @theme, which is not this file's to add.
const ARTWORK = 'h-[1.15em] [&>svg]:block [&>svg]:h-full [&>svg]:w-auto'

function Mark() {
  // aria-hidden hides the master's own <title>kontrolplane</title> along with
  // the artwork; the accessible name comes from the wordtext beside it, or from
  // the aria-label on the mark-only variant.
  return (
    <span
      aria-hidden
      className={cn('inline-block shrink-0', ARTWORK)}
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
      className={cn('inline-block', ARTWORK, className)}
      dangerouslySetInnerHTML={{ __html: lockupSvg }}
    />
  )
}
