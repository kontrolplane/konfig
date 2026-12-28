import { createContext, useContext, type ReactNode } from 'react'
import { ArrowLeftIcon, ArrowUpIcon, FileWarningIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { Prose } from '@/components/Prose'
import { Logo } from '@/components/Logo'
import { subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { ContentsNav } from '@/features/documentation/components/ContentsNav'
import { HeadingAnchor } from '@/features/documentation/components/HeadingAnchor'

// Legal pages (terms, privacy) are served in two contexts from one source of
// copy: `LegalContent` renders the document body and is dropped straight into
// the authenticated app shell, while `PublicLegalPage` wraps it as a standalone,
// pre-auth page (linked from the login screen) with its own container and a way
// back to sign in. Copy is written lowercase to match the rest of the app.
//
// That last sentence holds for the sentences we wrote and stops at the names
// the document quotes - "GDPR", "GitHub", "EEA" keep their own casing, because
// a document that misspells the regulation it explains is misquoted rather than
// styled. See the note above `LegalContent` for the mechanism that makes that
// stick, and content.tsx for the copy.
export type LegalSection = { id: string; title: string; body: ReactNode }

// Which of the two documents this is. Needed because they cross-reference each
// other, and the target of that reference depends on which page is rendering
// (see LegalPresentation below).
export type LegalDocId = 'terms' | 'privacy'

export type LegalDoc = {
  id: LegalDocId
  title: string
  // Human-readable effective date. Static string, not derived, so the document
  // states exactly when its terms took effect.
  effectiveDate: string
  intro: ReactNode
  sections: LegalSection[]
}

// The element id a whole document's heading carries on the combined in-app
// page. Both the cross-reference below and `DocHeading` (which renders the
// target) derive it from here: an anchor whose target has been renamed is a
// link that silently does nothing, which is the one failure mode an
// in-document link has, and nothing about it looks broken in a review.
//
// Deliberately not exported, and neither is the context below - a module that
// exports components and plain values loses fast refresh for every component in
// it, so what leaves this file is components only, and `DocHeading` and
// `CombinedDocuments` are how the two callers reach these.
const docAnchor = (id: LegalDocId) => `document-${id}`

// How the document is being presented. The combined in-app page has both
// documents on it; a public page has one.
//
// Defaulting to 'standalone' rather than to 'combined' on purpose: the
// standalone answer is a route that exists in every context, while the combined
// answer is an anchor that only resolves when the other document is on the same
// page. If a future caller forgets the provider, the failure is a page
// navigation rather than a dead link.
const LegalPresentation = createContext<'standalone' | 'combined'>('standalone')

// Declares that both documents are on the page, so each one's cross-reference
// to the other resolves to an anchor rather than to a route.
export function CombinedDocuments({ children }: { children: ReactNode }) {
  return <LegalPresentation value="combined">{children}</LegalPresentation>
}

// One document's heading on the combined page, carrying the anchor the other
// document's cross-reference points at.
//
// h2, because the page's own h1 is the PageHeader above it ("terms & privacy")
// and the sections below step to h3. The standalone page has no page heading
// above the document, so there the document's title is the h1 and its sections
// are h2 - which is why this is not shared with `LegalContent`: the same words
// are a different level of the outline in the two presentations, and that
// outline is how a screen-reader user navigates a document this long.
export function DocHeading({ doc }: { doc: LegalDoc }) {
  return (
    <div id={docAnchor(doc.id)} className="scroll-mt-6 space-y-1 border-b border-border pb-4">
      {/* Named steps: these were text-[17px] and text-[15px], sizes with no
          matching line-height and no place on the scale. */}
      <h2 className="text-lg font-semibold text-foreground">{doc.title}</h2>
      <p className={subtextClass}>effective {doc.effectiveDate}</p>
    </div>
  )
}

// A cross-reference from one document to the other, as it appears in the copy
// ("...and by our privacy policy").
//
// This was a raw <a href="/legal/privacy"> in the copy, which was wrong in both
// contexts at once. Inside the app shell it navigated a signed-in operator out
// of the shell onto the public standalone page - no sidebar, and "back to sign
// in" as its only way out - when the document they wanted was a few thousand
// pixels further down the page they were already on. On the public page it was
// a full document reload out of and back into the same SPA.
export function DocLink({ doc, children }: { doc: LegalDocId; children: ReactNode }) {
  const presentation = useContext(LegalPresentation)

  if (presentation === 'combined') return <a href={`#${docAnchor(doc)}`}>{children}</a>

  // Two literals rather than a template, because that is what keeps TanStack's
  // `to` inference (and so its route-existence check) on this link.
  return <Link to={doc === 'terms' ? '/legal/terms' : '/legal/privacy'}>{children}</Link>
}

// The notice that this text is not yet binding. One component rather than the
// same block typed here and again in the combined in-app view, where the two
// copies had already drifted to different last sentences.
//
// Remove the whole thing once real terms are in place.
export function PlaceholderNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
      <FileWarningIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      {/* The measure is on the paragraph, not on the box. This notice is the
          only prose on the in-app page that sits outside the document column,
          and the shell caps nothing, so it rendered as a single 140-character
          line at 1024 and would be ~300 characters on a 2560px monitor - the
          one line length nobody can track back to. Capping the box instead was
          the other option and looked worse: the notice is a page-wide banner
          above a two-column layout, and narrowing it left it ending short of
          both columns. FlowPanel made the same call for the same reason - a
          full-width panel with capped prose inside it.

          Inert on the public page, where PublicLegalPage's own max-w-2xl is
          already narrower than this. */}
      <p className={cn(subtextClass, 'max-w-3xl leading-relaxed')}>{children}</p>
    </div>
  )
}

// `data-verbatim` on the document as a whole, and it is the difference between
// rendering a legal document and misquoting one.
//
// index.css lowercases every h1-h6 as console chrome, on the reasoning that a
// heading is a word we wrote. That reasoning stops at the door of a legal text:
// this is a document somebody drafted and counsel will approve, its headings
// name regulations and jurisdictions, and the CSS was rewriting them - "9. your
// rights (EEA, UK & Switzerland)" reached the reader as "9. your rights (eea,
// uk & switzerland)" and the privacy policy's own defined term "GDPR" as
// "gdpr". A policy that misspells the regulation it is explaining is not a
// styling problem.
//
// On the wrapper rather than on each heading: `[data-verbatim] *` cascades, the
// body copy underneath is the same document and wants the same treatment, and
// one attribute cannot be forgotten on the next section the way twenty could.
// Everything inside is authored copy, so the words we wrote are unaffected -
// they are written lowercase in content.tsx and render exactly as written.
export function LegalContent({ doc }: { doc: LegalDoc }) {
  return (
    <div data-verbatim className="space-y-8">
      <header className="space-y-2 border-b border-border pb-6">
        <h1 className="text-xl font-semibold">{doc.title}</h1>
        <p className={subtextClass}>effective {doc.effectiveDate}</p>
      </header>

      <PlaceholderNotice>
        this is placeholder copy pending legal review and is not a binding agreement. replace it
        with text approved by counsel before launch.
      </PlaceholderNotice>

      {/* The shared reading surface. The same ~230-character chain of arbitrary
          variants used to be typed here and twice more in the in-app legal view,
          with the code chip and the list markers drifting between copies. */}
      <Prose className="leading-relaxed">{doc.intro}</Prose>

      {/* A contents list, which this page did not have: eighteen numbered
          sections in one column, and a visitor from the login screen looking
          for "how is my data transferred" had to scroll the whole policy to
          find it. Folded behind its button at every width - there is no second
          column here to stand it in, and open by default it would put a
          screenful of links between the intro and the first section. */}
      <ContentsNav
        label="contents"
        labelId={`${doc.id}-contents-label`}
        listId={`${doc.id}-contents-list`}
        collapse="always"
      >
        <ul className="text-ui">
          {doc.sections.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                className="focus-ring-inset block border-l-2 border-border/60 py-1 pl-3 text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
              >
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      </ContentsNav>

      <div className="max-w-2xl space-y-10">
        {doc.sections.map((s) => (
          <section key={s.id} id={s.id} className="scroll-mt-6 space-y-3">
            {/* A named step: text-[15px] set a size with no line-height.
                Anchored, so a section can be linked to directly - the same
                affordance the in-app page and the documentation give. */}
            <h2 className="text-base font-semibold text-foreground">
              <HeadingAnchor href={`#${s.id}`}>{s.title}</HeadingAnchor>
            </h2>
            <Prose className="leading-relaxed">{s.body}</Prose>
          </section>
        ))}
      </div>
    </div>
  )
}

// Standalone presentation for unauthenticated visitors arriving from the login
// screen: its own page container plus a link back to sign in.
//
// `<main>` and the mark are both here because nothing else is. This renders off
// the root route, outside the app shell, so there is no sidebar <main> above it
// to be the page's landmark and no chrome naming the product - which is the
// shape /login and the invite page already have, for the same reason: the mark
// is the only clue a signed-out visitor has that the link led where it claimed.
//
// min-h-svh, not min-h-screen: `vh` is wrong on a mobile browser whose address
// bar retracts, and ESLint blocks it.
//
// px-4 below sm: px-6 on a 360px phone left the document a 312px column, and
// every rem of gutter is a word per line on a text this long.
export function PublicLegalPage({ doc }: { doc: LegalDoc }) {
  // The page's own top, for the link at the end. Not the first section's id,
  // which is below the title, the effective date and the not-binding notice.
  const top = `${doc.id}-top`
  return (
    <main id={top} className="mx-auto min-h-svh max-w-2xl px-4 py-12 sm:px-6">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <Logo />
        <Link
          to="/login"
          className={cn(
            subtextClass,
            'focus-ring inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground',
          )}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          back to sign in
        </Link>
      </div>
      <LegalContent doc={doc} />
      <div className="mt-12 border-t border-border pt-6">
        <a
          href={`#${top}`}
          className={cn(
            subtextClass,
            'focus-ring inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground',
          )}
        >
          <ArrowUpIcon aria-hidden className="size-3.5" />
          back to top
        </a>
      </div>
    </main>
  )
}
