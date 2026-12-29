import { memo, useEffect, useState } from 'react'
import { ArrowUpIcon } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { ContentsNav } from '@/features/documentation/components/ContentsNav'
import { HeadingAnchor } from '@/features/documentation/components/HeadingAnchor'

import { sections } from './content'

// Scroll-spy: highlight the section nearest the top of the viewport in the
// table of contents. The bottom rootMargin biases selection toward whatever the
// reader has scrolled to, rather than whatever is merely on screen.
export function View() {
  const [activeId, setActiveId] = useState(sections[0].id)

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) setActiveId(visible[0].target.id)
      },
      { rootMargin: '0px 0px -70% 0px' },
    )
    for (const s of sections) {
      const el = document.getElementById(s.id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])

  return (
    <div className="pb-4">
      {/* PageHeader rather than a scale of its own. The title here was
          text-[32px] against the text-xl every other page's title sits at, under
          a border nothing else has, so the reference read as a different product
          - and an arbitrary px size ships no line-height, which is exactly what
          the named --text-* steps exist to carry. The rule stays, because it does
          separate the reference from the chrome above it. */}
      <header className="border-b border-border pb-8">
        <PageHeader
          title="documentation"
          className="mb-0"
          description="how to declare, apply, and target machine configuration with konfig: from a first converge through resources and profiles to secrets, the config repo, fleet automation, and who is allowed to do what."
        />
      </header>

      <div className="mt-10 flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-12">
        {/* The contents outrun a short window, and a sticky element clipped by
            the viewport cannot be scrolled to, so it scrolls itself.

            svh rather than vh, which §3 and the eslint config both ban: a vh
            unit is measured against the largest viewport, so on iPad Safari the
            last few contents entries sat under the collapsed toolbar with no
            way to reach them. dvh was the other candidate and is worse here -
            it re-measures as the toolbar hides and shows, which resizes a
            container the reader is mid-scroll in and jumps their place. svh is
            the stable floor: at most 3rem of slack when the chrome is hidden,
            and never a clipped entry. */}
        <ContentsNav
          label="on this page"
          labelId="contents-label"
          listId="contents-list"
          labelClassName="pl-4"
          className="lg:sticky lg:top-6 lg:max-h-[calc(100svh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
        >
          {/* Named rather than only aria-labelled. On a phone the two columns
              stack, so this list is seventeen links sitting above the document
              with nothing saying what they are; a sighted reader got no label
              at all where a screen reader got one. labelClass and not an <h2>
              deliberately - it needs the look of a section label, and a real
              heading here would put "on this page" into the document outline
              beside the seventeen sections it indexes. ContentsNav owns that
              label now, and folds the list behind a button below lg. */}
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  // Scroll-spy shows the reader's place visually; name it too, so
                  // it is not colour and weight alone.
                  aria-current={activeId === s.id ? 'location' : undefined}
                  // One line per entry. The titles are kept short enough to fit
                  // the 14rem column (content.tsx), and this is the backstop:
                  // a wrapped entry doubled its row in a list scanned by its
                  // left edge, so a title that ever outgrows the column ends
                  // in an ellipsis with the whole of it on hover instead.
                  title={s.title}
                  className={cn(
                    'focus-ring-inset block truncate border-l-2 py-1.5 pl-4 text-ui transition-colors',
                    activeId === s.id
                      ? 'border-foreground font-medium text-foreground'
                      : 'border-border/60 text-muted-foreground hover:border-foreground/40 hover:text-foreground',
                  )}
                >
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </ContentsNav>

        <DocumentBody />
      </div>
    </div>
  )
}

// The document column, split out of View and memoised so the scroll-spy does
// not re-render it. activeId changes every time the reader crosses a section
// boundary, and only the contents list reads it; the body depends on nothing
// but the module-level `sections`, so with no props the memo never re-renders
// after mount. Before, each tick re-created seventeen section shells, headings
// and Prose wrappers just to find nothing had changed.
const DocumentBody = memo(function DocumentBody() {
  return (
    <div className="min-w-0 max-w-2xl flex-1">
      {sections.map((s) => (
        <section
          key={s.id}
          id={s.id}
          aria-labelledby={`${s.id}-heading`}
          className="scroll-mt-8 mt-12 border-t border-border pt-12 first:mt-0 first:border-t-0 first:pt-0"
        >
          {/* The heading owns the anchor, not the other way round, so the
              section keeps its place in the document outline while still
              handing the reader a link to quote. */}
          <h2
            id={`${s.id}-heading`}
            className="mb-4 text-lg font-semibold tracking-tight text-foreground"
          >
            <HeadingAnchor href={`#${s.id}`}>{s.title}</HeadingAnchor>
          </h2>
          {/* Prose rather than the ~500-character variant chain this used to
              be. Two things it changes beyond the deduplication: h3 is
              styled, so "consuming the stream yourself" is a subheading
              again rather than a paragraph in disguise, and the body is
              primary text - a reference document is the one surface that is
              nothing but reading, and it was set in the console's secondary
              colour throughout.

              The wrapper is content-visibility: auto, so the browser skips
              style, layout and paint for every section body that is off
              screen. The page is ~2000 elements and ~180KB of markup (most of
              it highlighted code), and on first paint the reader sees one or
              two sections of seventeen. contain-intrinsic-size gives a skipped
              body a placeholder height so the scrollbar is roughly right, and
              its `auto` keyword makes the browser remember the real height
              once a body has rendered, so scrolling back up does not jump.
              Anchors stay exact: the ids are on the sections and headings,
              which are outside the wrapper, and a jump only lays out what it
              lands on - the skipped bodies above it keep their placeholder
              height and so do not shift it. Find-in-page still sees skipped
              content.

              -m-2 p-2 because content-visibility always implies paint
              containment, which clips at the padding box: without the inset
              a link's focus ring or a code sample's shadow at the column's
              edge would be cut off. The negative margin cancels the padding
              (and collapses against the heading's and next section's margins
              the same way), so the text sits exactly where it did. */}
          <div className="-m-2 p-2 [contain-intrinsic-size:auto_640px] [content-visibility:auto]">
            <Prose className="space-y-4 leading-7">{s.body}</Prose>
          </div>
        </section>
      ))}

      <div className="mt-12 border-t border-border pt-6">
        <a
          href="#getting-started"
          className={cn(
            labelClass,
            'focus-ring inline-flex items-center gap-1.5 rounded-sm font-mono transition-colors hover:text-foreground',
          )}
        >
          <ArrowUpIcon aria-hidden className="size-3.5" />
          back to top
        </a>
      </div>
    </div>
  )
})
