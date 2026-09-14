import { useEffect, useState } from 'react'
import { ArrowUpIcon, Link2Icon } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass } from '@/components/typography'
import { cn } from '@/lib/utils'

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

      <div className="mt-10 flex flex-col gap-12 lg:flex-row lg:items-start">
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
        <nav
          aria-labelledby="contents-label"
          className="lg:sticky lg:top-6 lg:max-h-[calc(100svh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
        >
          {/* Named rather than only aria-labelled. On a phone the two columns
              stack, so this list is seventeen links sitting above the document
              with nothing saying what they are; a sighted reader got no label
              at all where a screen reader got one. labelClass and not an <h2>
              deliberately - it needs the look of a section label, and a real
              heading here would put "on this page" into the document outline
              beside the seventeen sections it indexes. */}
          <p id="contents-label" className={cn(labelClass, 'mb-3 pl-4')}>
            on this page
          </p>
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  // Scroll-spy shows the reader's place visually; name it too, so
                  // it is not colour and weight alone.
                  aria-current={activeId === s.id ? 'location' : undefined}
                  className={cn(
                    'focus-ring-inset block border-l-2 py-1.5 pl-4 text-ui transition-colors',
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
        </nav>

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
                <a
                  href={`#${s.id}`}
                  className="focus-ring group inline-flex w-fit items-center gap-2 rounded-sm"
                >
                  {s.title}
                  <Link2Icon
                    aria-hidden
                    className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                </a>
              </h2>
              {/* Prose rather than the ~500-character variant chain this used to
                  be. Two things it changes beyond the deduplication: h3 is
                  styled, so "consuming the stream yourself" is a subheading
                  again rather than a paragraph in disguise, and the body is
                  primary text - a reference document is the one surface that is
                  nothing but reading, and it was set in the console's secondary
                  colour throughout.
 */}
              <Prose className="space-y-4 leading-7">{s.body}</Prose>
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
      </div>
    </div>
  )
}
