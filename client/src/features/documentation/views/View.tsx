import { useEffect, useState } from 'react'
import { ArrowUpIcon, Link2Icon } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { sections } from '../content'

// The shell of the static end-user documentation: the table of contents, the
// scroll-spy that tracks the reader's place in it, and the section frame. The
// copy itself lives in ../content, one module per section - it used to sit
// above this component in the same file, 1,170 lines of it, which put the
// layout 91% of the way down a module nobody opened.

// The fragment the reader arrived with, if it names a section. Read from
// window rather than from the router because the router carries no hash state
// here and this runs once, before paint. Matched against the section ids rather
// than trusted: a hash is whatever was in the url, and this feeds
// getElementById and the contents highlight.
function hashSectionId() {
  const id = window.location.hash.slice(1)
  return sections.some((s) => s.id === id) ? id : undefined
}

export function View() {
  // Seeded from the fragment so the contents highlight the section the reader
  // asked for on the first paint, rather than "getting started" until the
  // observer catches up.
  const [activeId, setActiveId] = useState(() => hashSectionId() ?? sections[0].id)

  useEffect(() => {
    // Honour the fragment now the section elements exist. This route is a
    // lazyRouteComponent, so on a cold load of /documentation#secrets the
    // browser processes the fragment while the chunk is still being fetched,
    // finds no element with that id, and gives up - and nothing retried it.
    // The whole page is built on fragments (a link per section in the
    // contents, ~15 cross-references in the prose), so every shared link,
    // every bookmark and every refresh after clicking the contents landed the
    // reader at the top of a 1,300-line document instead.
    const id = hashSectionId()
    if (id) document.getElementById(id)?.scrollIntoView()

    // Scroll-spy: highlight the section nearest the top of the viewport in the
    // table of contents. The bottom rootMargin biases selection toward whatever
    // the reader has scrolled to, rather than whatever is merely on screen.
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
          separate the reference from the chrome above it.
          It owns #top, so "back to top" reaches the document head: it pointed at
          #getting-started, which is the first section, below the title and the
          description. */}
      <header id="top" className="border-b border-border pb-8">
        <PageHeader
          title="documentation"
          className="mb-0"
          description="how to declare, apply, and target machine configuration with konfig: from a first converge through resources and profiles to secrets, the config repo, fleet automation, and who is allowed to do what."
        />
      </header>

      <div className="mt-10 flex flex-col gap-12 lg:flex-row lg:items-start">
        {/* The contents outrun a short window, and a sticky element clipped by
            the viewport cannot be scrolled to, so it scrolls itself.
            Named by its own visible heading rather than by an aria-label: the
            column of links had no label a sighted reader could see, and a
            heading serves both if the nav points at it. */}
        <nav
          aria-labelledby="toc-heading"
          className="lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
        >
          <p id="toc-heading" className={cn(labelClass, 'mb-3 pl-4')}>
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
                    // focus-ring, like every other hand-built interactive
                    // element in the console: these 17 links, the heading
                    // anchors below and "back to top" were the page's whole
                    // navigation and all of it fell back to the global
                    // outline-ring/50 while the copy button inside the code
                    // panes used the shared ring.
                    'focus-ring block rounded-sm border-l-2 py-1.5 pl-4 text-ui transition-colors',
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
                  colour throughout. Leading comes from Prose too now: the
                  leading-7 this passed was a 2.0 ratio propping up type that was
                  too small, and the type is no longer too small. */}
              <Prose className="space-y-4">{s.body}</Prose>
            </section>
          ))}

          <div className="mt-12 border-t border-border pt-6">
            <a
              href="#top"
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
