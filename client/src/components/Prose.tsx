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
//
// Sized for reading rather than for the console's chrome. It used to be
// `text-sm` on `max-w-2xl`: 12.6px under the 90% root (see index.css), across a
// ~92-character measure - the console's dense ui size, applied to the 641-line
// legal document and the 1353-line reference, which are the two longest things
// anyone reads here. That is a table-row size on a line too long to track back
// to the start of the next one. `text-base` on 68ch is the same decision the
// brand's own tokens make (--fs-prose 17.5px on --measure 62ch): the reading
// size is a step up from the interface, not the same step, and the measure
// comes down with it. Leading is the brand's --lh-prose (1.75) for the same
// reason - long-form gets the most open of the four roles. h3 moves up with the
// body so a subheading still reads as one, and the paragraph gap goes with
// them: at 1.75 leading a space-y-3 gap is narrower than the gap between two
// lines of one paragraph, so the paragraphs stop being paragraphs.
export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'max-w-[68ch] space-y-4 text-base leading-(--lh-prose) text-foreground',
        '[&_h3]:mt-6 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-foreground',
        '[&_strong]:font-semibold [&_strong]:text-foreground',
        // prose-link rather than the three classes it is made of: this is the
        // one component named for prose, and it was the one place not using the
        // utility that exists because "a link in a sentence" had drifted into
        // three appearances. It also brings the focus ring with it.
        '[&_a]:prose-link',
        // Scoped to a code that is not the one inside a `pre`. As a plain
        // descendant rule (`[&_code]`) this also hit every CodeBlock sample,
        // giving syntax-highlighted code an inline chip's background, padding
        // and font-size - so the one component that renders code properly was
        // restyled by the component wrapping it.
        '[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted',
        '[&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-ui',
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
