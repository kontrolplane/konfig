import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeftIcon, FileWarningIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Prose } from '@/components/Prose'
import { currentAccount } from '@/lib/auth'

// Legal pages (terms, privacy) are served in two contexts from one source of
// copy: `LegalContent` renders the document body and is dropped straight into
// the authenticated app shell, while `PublicLegalPage` wraps it as a standalone
// page outside the shell (linked from the login screen, and from the
// cross-links between the two documents) with its own container and a way back.
// Copy is written lowercase to match the rest of the app.
export type LegalSection = { id: string; title: string; body: ReactNode }

export type LegalDoc = {
  title: string
  // Human-readable effective date. Static string, not derived, so the document
  // states exactly when its terms took effect.
  effectiveDate: string
  intro: ReactNode
  sections: LegalSection[]
}

// The "this is not binding" notice, exported because the in-app view renders
// the same warning above its own copy of both documents. It used to be typed
// out in both places as the same hand-built `flex gap-3 rounded-lg border
// bg-muted/40` block with a different closing sentence in each, so the two
// pages disagreed about what an operator still had to do to the text. It is an
// Alert now, and a `warning` one: a notice saying the document on screen is not
// a binding agreement is a warning, not a muted aside.
export function LegalPlaceholderNotice() {
  return (
    <Alert variant="warning">
      <FileWarningIcon />
      <AlertDescription>
        <p>
          this is placeholder copy pending legal review and is not a binding agreement. bracketed{' '}
          <code>[values]</code> must be completed and the text approved by counsel before launch.
        </p>
      </AlertDescription>
    </Alert>
  )
}

export function LegalContent({ doc }: { doc: LegalDoc }) {
  return (
    <div className="space-y-8">
      <header className="space-y-2 border-b border-border pb-6">
        <h1 className="text-xl font-semibold">{doc.title}</h1>
        <p className="text-ui text-muted-foreground">effective {doc.effectiveDate}</p>
      </header>

      {/* Boilerplate pending review by counsel, not binding legal text. Remove
          once real terms are in place. */}
      <LegalPlaceholderNotice />

      {/* The shared reading surface. The same ~230-character chain of arbitrary
          variants used to be typed here and twice more in the in-app legal view,
          with the code chip and the list markers drifting between copies. */}
      <Prose className="leading-relaxed">{doc.intro}</Prose>

      <div className="max-w-2xl space-y-10">
        {doc.sections.map((s) => (
          <section key={s.id} id={s.id} className="space-y-3">
            {/* A named step: text-[15px] set a size with no line-height. */}
            <h2 className="text-base font-semibold text-foreground">{s.title}</h2>
            <Prose className="leading-relaxed">{s.body}</Prose>
          </section>
        ))}
      </div>
    </div>
  )
}

// Standalone presentation for visitors arriving outside the app shell: its own
// page container plus a way back.
export function PublicLegalPage({ doc }: { doc: LegalDoc }) {
  // These pages render outside the shell, so SiteHeader - the only thing in the
  // console that writes document.title - never runs for them, and a bookmarked
  // privacy policy was indistinguishable from the dashboard in a tab strip or a
  // history list. Same "<page> · konfig" shape the in-app trail uses.
  useEffect(() => {
    document.title = `${doc.title} · konfig`
  }, [doc.title])

  // The exit is chosen from the session rather than hardcoded to /login: these
  // pages are also where a signed-in reader lands when they follow the
  // cross-link between the two documents, and telling someone who is already
  // signed in to "go back to sign in" is a dead end.
  const signedIn = !!currentAccount()

  return (
    <div className="mx-auto min-h-svh max-w-2xl px-6 py-12">
      <Link
        to={signedIn ? '/' : '/login'}
        className="focus-ring mb-6 inline-flex items-center gap-1.5 rounded-sm text-ui text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3.5" />
        {signedIn ? 'back to the console' : 'back to sign in'}
      </Link>
      <LegalContent doc={doc} />
    </div>
  )
}
