import { useState, type ReactNode } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { labelClass } from '@/components/typography'
import { cn } from '@/lib/utils'

// The table of contents beside a long reading page: the documentation, and the
// terms & privacy page that mirrors it.
//
// At lg it is the sticky column it always was. Below lg the two columns stack,
// and the list then sat in full above the document - seventeen links on the
// documentation page and thirty-five on the legal one, which is most of a phone
// screen (the legal contents alone measured ~1900px) of navigation to scroll
// past before the first sentence. So below lg it folds behind a disclosure
// button, closed by default: the reader who wants to jump opens it, and the one
// who came to read starts reading.
//
// `collapse="always"` is for a page with no second column to put it in - the
// public legal documents, a single max-w-2xl column at every width - where the
// same reasoning holds at every breakpoint.
//
// Not a <details>. Its closed content is not rendered at all, and the lg layout
// needs the list on screen whatever the disclosure's state; a `max-lg:hidden`
// class on the list is the only way to say "closed, but only below lg". The
// list stays in the markup either way, so every anchor is in the page source,
// in find-in-page once opened, and in the tests that resolve them.
export function ContentsNav({
  label,
  labelId,
  listId,
  collapse = 'below-lg',
  className,
  labelClassName,
  children,
}: {
  label: string
  // The id the nav is labelled by. The visible label at lg is the element that
  // carries it; below lg it is display:none and still names the nav, because
  // aria-labelledby reads hidden targets.
  labelId: string
  // What the disclosure button controls.
  listId: string
  collapse?: 'below-lg' | 'always'
  className?: string
  labelClassName?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)

  return (
    <nav aria-labelledby={labelId} className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'focus-ring flex w-full items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-ui font-medium text-foreground transition-colors hover:bg-muted/50',
          collapse === 'below-lg' && 'lg:hidden',
        )}
      >
        {label}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </button>
      <p
        id={labelId}
        className={cn(
          labelClass,
          'mb-3',
          collapse === 'below-lg' ? 'max-lg:hidden' : 'hidden',
          labelClassName,
        )}
      >
        {label}
      </p>
      {/* Choosing an entry closes the list again, so a phone reader lands on
          the section rather than on the open contents still covering it.
          Delegated from the wrapper because the entries are the caller's; at
          lg the list is never hidden, so closing it there changes nothing. */}
      <div
        id={listId}
        onClick={(event) => {
          if ((event.target as Element).closest('a')) setOpen(false)
        }}
        className={cn(
          'max-lg:mt-3',
          collapse === 'always' && 'mt-3',
          !open && (collapse === 'below-lg' ? 'max-lg:hidden' : 'hidden'),
        )}
      >
        {children}
      </div>
    </nav>
  )
}
