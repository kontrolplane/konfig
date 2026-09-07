import logoUrl from '@/assets/logo-white-no-border.png'
import { cn } from '@/lib/utils'

// konfig mark + lowercase mono wordmark.
//
// The asset is a white mark, and the only one we ship. It sits on --sidebar
// (oklch 0.985) and on the login page's --background (oklch 1), so in the light
// theme it was white-on-white and effectively invisible. The mark is a solid
// monochrome glyph with an alpha channel, so `invert` turns it black without
// touching transparency - one filter instead of shipping and maintaining a
// second PNG. Dark theme keeps it as authored.
export function Logo({ className = '' }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-mono tracking-tight', className)}>
      <img src={logoUrl} alt="" className="h-5 w-auto invert dark:invert-0" />
      konfig
    </span>
  )
}
