import { memo, useEffect, useState } from 'react'
import { ArrowUpIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass, subtextClass } from '@/components/typography'
import { ContentsNav } from '@/features/documentation/components/ContentsNav'
import { HeadingAnchor } from '@/features/documentation/components/HeadingAnchor'
import type { LegalDoc } from './LegalDocument'
import { CombinedDocuments, DocHeading, PlaceholderNotice } from './LegalDocument'
import { termsDoc, privacyDoc } from './content'

// In-app "terms & privacy" page: both documents on one page, behind the app
// shell, with a grouped table of contents and scroll-spy (mirrors the
// documentation page). The public, pre-auth pages render each document on its
// own via PublicLegalPage; this combined view is what the sidebar links to.
const docs: LegalDoc[] = [termsDoc, privacyDoc]

// Hoisted out of the component. It was derived on every render and then read by
// an effect with an empty dependency list, which needed an
// exhaustive-deps suppression to be honest about the mismatch - and `docs` is a
// module constant, so the array is the same one every time. §9: a value derived
// from nothing that changes is a computation, and this one can be done once.
const ALL_IDS = docs.flatMap((d) => d.sections.map((s) => s.id))

// The id the "back to top" link points at. It used to point at the first
// section, which is the top of the *first document* and several hundred pixels
// below the actual top of the page: the heading, the effective dates and the
// notice that none of this is binding yet were all skipped over. An anchor
// needs a real target, so the page provides one.
const TOP = 'legal-top'

// Highlight the section nearest the top of the viewport in the contents.
export function View() {
  const [activeId, setActiveId] = useState(ALL_IDS[0])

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
    for (const id of ALL_IDS) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])

  return (
    // 'combined' rather than the default: both documents are on this page, so
    // each one's cross-reference to the other is an in-page anchor. Left at
    // the default it was a route navigation that dropped a signed-in operator
    // out of the app shell onto the public page, which offers "back to sign in"
    // as its only way out.
    <CombinedDocuments>
      <div id={TOP} className="space-y-8">
        {/* PageHeader rather than a hand-rolled copy of it: this reimplemented the
          same title/description pair and added a `border-b pb-6` rule no other
          page in the console draws under its heading. */}
        <PageHeader
          title="terms & privacy"
          description="the terms of service and privacy policy that govern your use of konfig."
          className="mb-0"
        />

        {/* Placeholder notice: boilerplate pending review by counsel, not binding
          legal text. Remove once real terms are in place. */}
        <PlaceholderNotice>
          this is placeholder copy pending legal review and is not a binding agreement. bracketed{' '}
          <code>[values]</code> must be completed and the text approved by counsel before launch.
        </PlaceholderNotice>

        {/* data-verbatim on everything below the page's own heading, because
            everything below it is the document rather than the console. See the
            long note in LegalDocument.tsx: index.css lowercases h1-h6 and
            `nav`, so without this both the section headings and every entry in
            the contents list rewrote the document's proper nouns - "9. your
            rights (EEA, UK & Switzerland)" arrived as "...(eea, uk &
            switzerland)". The PageHeader above stays outside it: "terms &
            privacy" is the console naming a page, which is chrome. */}
        <div data-verbatim className="flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-10">
          {/* Named, and the active entry marked: the scroll-spy highlight was
            purely visual, so a screen reader met an unlabelled list of links
            with nothing saying which section was on screen. "on this page",
            the documentation's label, because the two pages are the same kind
            of surface and the label is now visible (ContentsNav shows it at lg
            and puts it on the disclosure button below). */}
          {/* max-h + overflow-y-auto, the same pair the documentation page's
              contents carries and for a worse case: this one indexes *two*
              documents, 35 entries plus two group labels, and the render
              measured it at roughly 1900px - nearly twice a laptop viewport.
              Stuck at top-6 with no height of its own, everything from the
              privacy policy's "9. your rights" downwards sat below the window
              with no way to scroll to it, because a sticky element pinned to
              the viewport does not move when the page does. The scroll-spy
              highlight lands on those entries all the same, so the marker for
              where the reader is was itself off screen.

              svh rather than vh, which §3 and the eslint config both ban - and
              not dvh, which re-measures as a mobile toolbar hides and shows and
              so jumps the place of a reader mid-scroll. See the longer note in
              documentation/views/View.tsx. */}
          <ContentsNav
            label="on this page"
            labelId="legal-contents-label"
            listId="legal-contents-list"
            className="lg:sticky lg:top-6 lg:max-h-[calc(100svh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
          >
            {docs.map((doc) => (
              <div key={doc.id} className="mb-6 last:mb-0">
                {/* pl-3 so the group label lines up with the entries' text,
                    not with the rail they hang from. */}
                <p className={cn(labelClass, 'mb-2 pl-3')}>{doc.title}</p>
                <ul className="text-ui">
                  {doc.sections.map((s) => (
                    <li key={s.id}>
                      <a
                        href={`#${s.id}`}
                        // aria-current="location", not "true". "page" is for a
                        // link to the page you are on and this is a position
                        // within one; the bare "true" is the unspecific fallback
                        // for when neither fits, and one does.
                        aria-current={activeId === s.id ? 'location' : undefined}
                        // The documentation page's rail: a visible track
                        // under every entry rather than a transparent one, so
                        // the active marker reads as a position on a line. focus-ring-inset because
                        // this list scrolls itself at lg, and an outset ring
                        // on an entry at the column's edge was clipped by that
                        // overflow - the focused entry showed half a ring.
                        className={cn(
                          'focus-ring-inset block border-l-2 py-1 pl-3 transition-colors',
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
              </div>
            ))}
          </ContentsNav>

          <Documents />
        </div>
      </div>
    </CombinedDocuments>
  )
}

// The document column, memoised for the same reason as the documentation
// page's: the scroll-spy's activeId changes at every section boundary and only
// the contents list reads it. This column reads nothing but the module-level
// `docs`, so without props the memo keeps all thirty-five sections and both
// intros out of every tick. DocLink inside still sees CombinedDocuments, since
// context reaches through a memo boundary.
//
// max-w-2xl on the column, not only on the Prose inside it. Prose carries
// its own measure, so the sentences were already the right width - but the
// rules were not: DocHeading's border-b under each document title, and the
// border-t above "back to top", are the column's width, and the column is
// flex-1 against a shell that caps nothing (see the note in
// components/Layout.tsx). In the render both rules overshot the text they
// underline by about 150px at 1024, and by a thousand on a wide monitor. The
// documentation page's body column already does this; now the two agree.
const Documents = memo(function Documents() {
  return (
    <div className="min-w-0 max-w-2xl flex-1 space-y-16">
      {docs.map((doc) => (
        <div key={doc.id} className="space-y-10">
          {/* Carries the whole document's anchor, so the other one's
              cross-reference lands on its heading rather than nowhere. */}
          <DocHeading doc={doc} />
          <Prose className="leading-relaxed">{doc.intro}</Prose>
          {doc.sections.map((s) => (
            <section key={s.id} id={s.id} className="scroll-mt-6 space-y-3">
              {/* Anchored, like the documentation's section headings: a
                  reader quoting "section 9" to a colleague or to counsel can
                  copy a link that lands on it. */}
              <h3 className="text-base font-semibold text-foreground">
                <HeadingAnchor href={`#${s.id}`}>{s.title}</HeadingAnchor>
              </h3>
              <Prose className="leading-relaxed">{s.body}</Prose>
            </section>
          ))}
        </div>
      ))}

      <div className="border-t border-border pt-6">
        <a
          href={`#${TOP}`}
          className={cn(
            subtextClass,
            'focus-ring inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground',
          )}
        >
          <ArrowUpIcon aria-hidden className="size-3.5" />
          back to top
        </a>
      </div>
    </div>
  )
})
