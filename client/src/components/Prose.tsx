import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

// Long-form reading: the documentation page, the legal documents.
//
// It exists because the same ~230-character chain of arbitrary variants
// ([&_a]:… [&_code]:… [&_ul]:…) was typed three times - twice in the legal view
// and again in the documentation - with the code chip at px-1.5 in one and px-1
// in another, and lists as custom ::before dots in one and list-disc in the
// next. Same content role, three treatments.
//
// Two things it fixes beyond deduplication. `h3` is styled: Tailwind's preflight
// resets headings to inherit, and the documentation's own prose wrapper styled
// a, code, li, strong and ul but not h3 - so every subheading in a 1300-line
// reference rendered as body text. And the body is `text-foreground`, not
// muted: muted is the console's secondary colour, and this is the one surface
// that is nothing but primary reading.
export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        // break-words because the documents this renders are full of values
        // that have no break opportunity in them - a konfig:// uri, a clone
        // url, a fully-qualified module name in a sentence. Without it one of
        // those sets the container's min-content and the measure below stops
        // being a measure.
        'max-w-2xl space-y-3 text-sm break-words text-foreground/90',
        '[&_h3]:mt-6 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-foreground',
        '[&_strong]:font-semibold [&_strong]:text-foreground',
        '[&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4',
        // Scoped to a code that is not the one inside a `pre`. As a plain
        // descendant rule (`[&_code]`) this also hit every CodeBlock sample,
        // giving syntax-highlighted code an inline chip's background, padding
        // and font-size - so the one component that renders code properly was
        // restyled by the component wrapping it.
        '[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted',
        '[&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-ui',
        // A chip that wraps at the end of a line is drawn as two pieces, and by
        // default each piece got only part of the box: the first lost its right
        // padding and rounded corners, the second its left, so `konfig apply`
        // split into a half-chip trailing off one line and another starting
        // the next. clone gives each piece the whole decoration. Forbidding the
        // break instead would push a long path off the side of a phone.
        '[&_:not(pre)>code]:box-decoration-clone',
        '[&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5',
        '[&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-5',
        '[&_li]:pl-1',
        className,
      )}
    >
      {children}
    </div>
  )
}
