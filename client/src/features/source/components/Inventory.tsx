import type { ComponentType } from 'react'
import type { LinkProps } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Braces,
  CalendarClock,
  FileBracesCorner,
  Layers,
  Package,
  Workflow,
  Zap,
} from 'lucide-react'

import { filesQuery } from '@/features/files/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { valuesQuery } from '@/features/values/queries'
import { modulesQuery } from '@/features/modules/queries'
import { reactorsQuery } from '@/features/reactors/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { InventoryRow } from '@/components/List'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

// One line of the inventory: what to call it, where it lives, and the read it
// is counted from.
interface Kind {
  to: LinkProps['to']
  label: string
  icon: ComponentType<{ className?: string }>
  // Structural, and only the four fields this panel reads, rather than
  // `UseQueryResult<unknown[]>`: a `UseQueryResult<Profile[]>` is not
  // assignable to one of `unknown[]` (its `refetch` returns the result type,
  // which puts the list in a contravariant position), so the generic would
  // force a cast at all seven call sites.
  query: { isPending: boolean; isError: boolean; data?: unknown[]; refetch: () => unknown }
}

// Everything konfig.hcl declares, so the source page answers "what did this
// repo actually produce?" and links straight to each list.
// Each count carries its own pending flag: without it a controlplane that is
// down renders the same em dash as one that is still answering, so the inventory
// read as "this repo declares nothing" whenever it could not be asked.
//
// The seven reads stay seven `useQuery` calls rather than a loop over the table
// below: a hook in a `.map` callback is a rules-of-hooks violation even when the
// array is a module constant, and the rule is right - the next edit that makes
// the table conditional silently reorders every hook on the page.
//
// The failure half is the reason this is no longer inline in View.tsx. The page
// had sixteen `isPending` checks against two `isError` ones, and fourteen of the
// sixteen were here: the seven counts each knew how to say "still asking" and
// none of them knew how to say "could not ask". On the page whose job is
// reporting what the git source declares, that is the worst available
// misreport - it reads as "the repo declares nothing", which sends an operator
// to a konfig.hcl that is fine while the thing that is actually broken says
// nothing at all.
export function Inventory() {
  const profiles = useQuery(profilesQuery())
  const values = useQuery(valuesQuery())
  const modules = useQuery(modulesQuery())
  const files = useQuery(filesQuery())
  const reactors = useQuery(reactorsQuery())
  const orchestrations = useQuery(orchestrationsQuery())
  const schedules = useQuery(schedulesQuery())

  const kinds: Kind[] = [
    { to: '/profiles', label: 'profiles', icon: Layers, query: profiles },
    { to: '/values', label: 'values', icon: Braces, query: values },
    { to: '/modules', label: 'modules', icon: Package, query: modules },
    { to: '/files', label: 'files', icon: FileBracesCorner, query: files },
    { to: '/automation', label: 'reactors', icon: Zap, query: reactors },
    {
      to: '/automation/orchestrations',
      label: 'orchestrations',
      icon: Workflow,
      query: orchestrations,
    },
    { to: '/automation/schedules', label: 'schedules', icon: CalendarClock, query: schedules },
  ]

  const failed = kinds.filter((kind) => kind.query.isError)
  const pending = kinds.some((kind) => kind.query.isPending)

  return (
    <Card className="gap-0 p-0">
      {/* A real list, so a screen reader announces how many kinds of thing the
          repo produced before the operator walks them. */}
      <ul aria-busy={pending} className="divide-y divide-border">
        {kinds.map((kind) => (
          <li key={kind.label}>
            <InventoryRow
              to={kind.to}
              label={kind.label}
              icon={kind.icon}
              // Not `data?.length`: a failed read has no data either, so
              // `undefined` here would be the em dash that means "none"
              // wearing the em dash that means "we do not know". It is
              // deliberately the same undefined the row already renders as a
              // dash - InventoryRow has no failed reading to pass - and the
              // line below is what makes the two distinguishable on the page.
              count={kind.query.isError ? undefined : kind.query.data?.length}
              loading={kind.query.isPending}
            />
          </li>
        ))}
      </ul>

      {failed.length > 0 && (
        // Not a live region (§2): this is state that is already here when the
        // operator arrives, not an answer to something they did. It names the
        // kinds rather than saying "some counts failed", because which list is
        // missing is the difference between "the repo declares no schedules"
        // and "nobody has been told what it declares".
        //
        // Rejected: leaving this to the rows. InventoryRow takes a `loading`
        // flag and has no failed state, so every one of these shows the same em
        // dash a zero-count row shows, and overlaying a marker on top of the
        // row's own count slot from out here is a positioned guess at another
        // component's layout. The prop belongs on the primitive; this panel is
        // the honest reading available from inside this feature.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2.5">
          <p className="min-w-0 flex-1 text-ui text-destructive">
            the controlplane did not answer for {list(failed.map((kind) => kind.label))}, so those
            counts are unknown rather than zero.
          </p>
          <Button
            size="sm"
            variant="outline"
            // refetch per failed read rather than invalidating the seven keys:
            // nothing was mutated, so there is no stale cache to clear - the
            // four reads that did answer are still correct and must not be
            // thrown away to retry the three that did not.
            onClick={() => {
              for (const kind of failed) void kind.query.refetch()
            }}
          >
            retry
          </Button>
        </div>
      )}
    </Card>
  )
}

// "profiles, values and modules". Our own copy, so the serial comma rule is
// ours too: none, because the labels are single words.
function list(labels: string[]): string {
  if (labels.length <= 1) return labels.join('')
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}
