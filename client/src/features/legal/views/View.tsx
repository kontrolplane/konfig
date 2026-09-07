import { useEffect, useState } from 'react'
import { ArrowUpIcon, FileWarningIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass } from '@/components/typography'
import type { LegalDoc } from './LegalDocument'
import { termsDoc, privacyDoc } from './content'

// In-app "terms & privacy" page: both documents on one page, behind the app
// shell, with a grouped table of contents and scroll-spy (mirrors the
// documentation page). The public, pre-auth pages render each document on its
// own via PublicLegalPage; this combined view is what the sidebar links to.
const docs: LegalDoc[] = [termsDoc, privacyDoc]

// Highlight the section nearest the top of the viewport in the contents.
export function View() {
  const allIds = docs.flatMap((d) => d.sections.map((s) => s.id))
  const [activeId, setActiveId] = useState(allIds[0])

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
    for (const id of allIds) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="space-y-8">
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
      <div className="flex gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
        <FileWarningIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="text-ui leading-relaxed text-muted-foreground">
          this is placeholder copy pending legal review and is not a binding agreement. bracketed{' '}
          <code>[values]</code> must be completed and the text approved by counsel before launch.
        </p>
      </div>

      <div className="flex flex-col gap-10 lg:flex-row lg:items-start">
        {/* Named, and the active entry marked: the scroll-spy highlight was
            purely visual, so a screen reader met an unlabelled list of links
            with nothing saying which section was on screen. */}
        <nav aria-label="contents" className="lg:sticky lg:top-6 lg:w-56 lg:shrink-0">
          {docs.map((doc) => (
            <div key={doc.title} className="mb-6">
              <p className={cn(labelClass, 'mb-3')}>{doc.title}</p>
              <ul className="space-y-0.5 text-ui">
                {doc.sections.map((s) => (
                  <li key={s.id}>
                    <a
                      href={`#${s.id}`}
                      aria-current={activeId === s.id ? 'true' : undefined}
                      className={cn(
                        'block border-l-2 py-1 pl-3 transition-colors',
                        activeId === s.id
                          ? 'border-foreground font-medium text-foreground'
                          : 'border-transparent text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {s.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="min-w-0 flex-1 space-y-16">
          {docs.map((doc) => (
            <div key={doc.title} className="space-y-10">
              <div className="space-y-1 border-b border-border pb-4">
                {/* Named steps: these were text-[17px] and text-[15px], sizes
                    with no matching line-height and no place on the scale. */}
                <h2 className="text-lg font-semibold text-foreground">{doc.title}</h2>
                <p className="text-ui text-muted-foreground">effective {doc.effectiveDate}</p>
              </div>
              <Prose className="leading-relaxed">{doc.intro}</Prose>
              {doc.sections.map((s) => (
                <section key={s.id} id={s.id} className="scroll-mt-6 space-y-3">
                  <h3 className="text-base font-semibold text-foreground">{s.title}</h3>
                  <Prose className="leading-relaxed">{s.body}</Prose>
                </section>
              ))}
            </div>
          ))}

          <div className="border-t border-border pt-6">
            <a
              href={`#${allIds[0]}`}
              className="inline-flex items-center gap-1.5 text-ui text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowUpIcon className="size-3.5" />
              back to top
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}
