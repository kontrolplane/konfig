import type { ReactNode } from 'react'
import { ArrowLeftIcon, FileWarningIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'

// Legal pages (terms, privacy) are served in two contexts from one source of
// copy: `LegalContent` renders the document body and is dropped straight into
// the authenticated app shell, while `PublicLegalPage` wraps it as a standalone,
// pre-auth page (linked from the login screen) with its own container and a way
// back to sign in. Copy is written lowercase to match the rest of the app.
export type LegalSection = { id: string; title: string; body: ReactNode }

export type LegalDoc = {
  title: string
  // Human-readable effective date. Static string, not derived, so the document
  // states exactly when its terms took effect.
  effectiveDate: string
  intro: ReactNode
  sections: LegalSection[]
}

export function LegalContent({ doc }: { doc: LegalDoc }) {
  return (
    <div className="space-y-8">
      <header className="space-y-2 border-b border-border pb-6">
        <h1 className="text-xl font-semibold">{doc.title}</h1>
        <p className="text-[13px] text-muted-foreground">effective {doc.effectiveDate}</p>
      </header>

      {/* Placeholder notice: this is boilerplate pending review by counsel, not
          binding legal text. Remove once real terms are in place. */}
      <div className="flex gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
        <FileWarningIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          this is placeholder copy pending legal review and is not a binding agreement. replace it
          with text approved by counsel before launch.
        </p>
      </div>

      <div className="max-w-2xl space-y-3 text-[13px] leading-relaxed text-muted-foreground">
        {doc.intro}
      </div>

      <div className="max-w-2xl space-y-10">
        {doc.sections.map((s) => (
          <section key={s.id} id={s.id} className="space-y-3">
            <h2 className="text-[15px] font-semibold text-foreground">{s.title}</h2>
            <div className="space-y-3 text-[13px] leading-relaxed text-muted-foreground [&_a]:underline [&_strong]:font-medium [&_strong]:text-foreground [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5">
              {s.body}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

// Standalone presentation for unauthenticated visitors arriving from the login
// screen: its own page container plus a link back to sign in.
export function PublicLegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <div className="mx-auto min-h-svh max-w-2xl px-6 py-12">
      <Link
        to="/login"
        className="mb-6 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3.5" />
        back to sign in
      </Link>
      <LegalContent doc={doc} />
    </div>
  )
}
