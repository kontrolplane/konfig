import { useQuery } from '@tanstack/react-query'
import { ScrollText } from 'lucide-react'
import { type Profile, type Requirement } from '@/lib/api/types'
import { profilesQuery } from '@/lib/queries/profiles'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

function requirementSummary(r: Requirement): string {
  if (r.operator === 'exists') return `${r.fact} exists`
  if (r.operator === 'in') return `${r.fact} in ${(r.values ?? []).join('|')}`
  return `${r.fact} ${r.operator} ${r.value ?? ''}`.trim()
}

// A short human summary of a profile's selector for the list row.
function selectorSummary(profile: Profile): string {
  const reqs = profile.selector.requirements
  if (reqs.length === 0) return 'all agents'
  return reqs.map(requirementSummary).join(', ')
}

export function View() {
  const { data: profiles, isLoading } = useQuery(profilesQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">profiles</h1>
        <p className="text-sm text-muted-foreground">managed in your git source</p>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>selector</TableHead>
              <TableHead>priority</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={3} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!profiles || profiles.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={3} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <ScrollText className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no profiles yet</p>
                      <p className="text-sm text-muted-foreground">
                        declare profiles in your config repo's konfig.hcl; the controlplane
                        syncs them here.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              profiles?.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="px-4 py-3 font-medium">{p.name}</TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    <code className="text-xs">{selectorSummary(p)}</code>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">{p.priority}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
