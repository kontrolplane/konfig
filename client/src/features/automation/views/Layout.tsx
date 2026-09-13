import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { reactorsQuery } from '@/features/reactors/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { sections, type Section } from '@/features/automation/sections'
import { CountPill, PageHeader } from '@/components/PageHeader'
import { FlowPanel } from '@/components/Flow'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cva } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// The runtime-behaviour section: reactors, orchestrations, and schedules. All
// three are declared in the git source and reconciled on sync, so they share
// one home rather than three separate nav entries.
//
// They are also the three objects nobody in the console triggers by hand, which
// is why this hub explains as much as it navigates. What each one *is* lives in
// sections.tsx: it is editorial copy, and as three blocks of prose inline here
// it was most of this file, so changing a sentence meant opening the layout.
//
// The nav card's surface, as a variant rather than a ternary inside cn(): the
// active and resting states are one design with one axis, and written as a
// ternary the two strings drifted (different border colours, different hover)
// without anything naming them as the same thing. The surface itself comes from
// ui/card.tsx rather than being re-typed here.
const navCard = cva('w-full min-w-0 gap-1 transition-colors', {
  variants: {
    active: {
      true: 'bg-muted/50 ring-foreground/25',
      false: 'hover:bg-muted/30 hover:ring-foreground/20',
    },
  },
  defaultVariants: { active: false },
})

// A per-section count mirrors the agent detail nav, giving each one's volume at
// a glance without opening it. Keyed to the labels so a renamed section cannot
// silently fall back to a count of zero.
//
// Which section is open decides which mechanism is explained below the nav.
// Reactors are the index route, so they are the fallback rather than a match.
export function Layout() {
  const { pathname } = useLocation()
  const { data: reactors } = useQuery(reactorsQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: schedules } = useQuery(schedulesQuery())

  // Undefined rather than 0 while a query is in flight or has failed: "reactors
  // 0" on the nav card reads as "you have no reactors", and then the page it
  // leads to correctly says the fetch failed. A dash says "we could not ask".
  const counts: Record<Section['label'], number | undefined> = {
    reactors: reactors?.length,
    orchestrations: orchestrations?.length,
    schedules: schedules?.length,
  }

  const active =
    sections.find((s) => !s.exact && pathname.startsWith(s.to)) ??
    sections.find((s) => s.exact) ??
    sections[0]

  return (
    <div>
      {/* This hub owns the heading for all three sections; the list pages under
          it render only their table, so there is one h1 for the section. */}
      <PageHeader
        title="automation"
        description={
          <>
            the three ways work happens with nobody at a terminal: an event fires a{' '}
            <strong className="font-medium text-foreground">reactor</strong>, the clock fires a{' '}
            <strong className="font-medium text-foreground">schedule</strong>, and an{' '}
            <strong className="font-medium text-foreground">orchestration</strong> is the ordered,
            multi-step work a schedule or the cli sets off. all three are declared in your git
            source&apos;s <code className="text-ui">konfig.hcl</code> and reconciled on sync.
          </>
        }
        action={
          <Button size="sm" variant="outline" asChild>
            <Link to="/orchestration-runs">
              <History aria-hidden />
              runs
            </Link>
          </Button>
        }
      />

      {/* The nav is three cards rather than three words: an operator who has not
          met these objects can tell them apart before clicking one. */}
      <nav aria-label="automation sections" className="mb-4">
        <ul className="grid gap-2 sm:grid-cols-3">
          {sections.map((section) => {
            const current = section.label === active.label
            const count = counts[section.label]
            return (
              <li key={section.label} className="flex">
                <Link
                  to={section.to}
                  // Active state is derived from the pathname above rather than
                  // from activeProps, because the same answer also decides which
                  // mechanism is explained below the nav: one source, not two.
                  //
                  // Both halves here are load-bearing. Link sets its own
                  // aria-current="page" whenever its target is active, and
                  // matching is prefix-based by default - so /automation counts
                  // as active on every route beneath it, and on
                  // /automation/orchestrations two cards announced themselves as
                  // the current page. `exact` makes Link's own answer agree with
                  // ours, and the explicit "false" (a real aria-current token,
                  // not undefined) overrides it rather than leaving it to a
                  // default. The visual highlight was always right; only the
                  // screen-reader announcement was wrong, which is exactly the
                  // kind of bug that survives a visual review.
                  activeOptions={{ exact: true }}
                  aria-current={current ? 'page' : 'false'}
                  className="focus-ring flex w-full min-w-0 rounded-xl"
                >
                  <Card size="sm" className={navCard({ active: current })}>
                    <span className="flex min-w-0 flex-col gap-1 px-(--card-spacing)">
                      <span className="flex items-center gap-2">
                        <section.icon
                          aria-hidden
                          className={cn(
                            'size-4 shrink-0',
                            current ? 'text-foreground' : 'text-muted-foreground',
                          )}
                        />
                        <span className="min-w-0 truncate text-sm font-medium">
                          {section.label}
                        </span>
                        {/* The same pill the page header uses: the nav rendered
                            its own with different padding and no vertical
                            padding, so one pill was two sizes on one screen. */}
                        <span className="ml-auto">
                          {count === undefined ? (
                            // The dash is the visual answer to "we could not
                            // ask", and on its own it is only a visual one: a
                            // screen reader announced "reactors, em dash", which
                            // carries none of the distinction the comment above
                            // is careful to preserve. The mark is hidden and the
                            // meaning said in words.
                            <span className="text-ui tabular-nums text-muted-foreground">
                              <span aria-hidden>&mdash;</span>
                              <span className="sr-only">count unavailable</span>
                            </span>
                          ) : (
                            <CountPill count={count} />
                          )}
                        </span>
                      </span>
                      <span className="text-ui leading-relaxed text-muted-foreground">
                        {section.blurb}
                      </span>
                    </span>
                  </Card>
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>

      {/* The open section's mechanism, in the same shape its detail pages use. */}
      <FlowPanel stages={active.stages} docs={active.docs} className="mb-6">
        {active.detail}
      </FlowPanel>

      <Outlet />
    </div>
  )
}
