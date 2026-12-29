import { lazy, memo, Suspense, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { FlaskConical, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

// The results body - the dry-run aggregation, StateReport and the converge
// parser under it - is loaded on demand. Almost nobody who opens a profile
// opens its dry run, and before this the profile page had to fetch and
// evaluate all of it before first paint, for the sake of one trigger button. The import is not started at module load,
// unlike the dashboard's donut: that chart is on screen whenever its page is,
// this panel is behind a click.
//
// The preload's failure is swallowed for the same reason Breakdown.tsx gives:
// lazy() makes its own import() on first render, which resolves from the module
// map when the preload worked and is a fresh attempt when it did not.
const loadResults = () => import('./ProfileDryRunResults')
const preload = () => {
  loadResults().catch(() => {})
}
const ProfileDryRunResults = lazy(() =>
  loadResults().then((module) => ({ default: module.ProfileDryRunResults })),
)

// A fleet-wide dry run, aggregated.
//
// `POST /profiles/{id}/test` has fanned a dry run out to every matching agent
// since phase 2 and nothing called it, because the raw answer is unreadable: the
// question is "a PR is open, 43 hosts match, does this change 43 motd files or
// restart 43 nginxes", and 43 near-identical reports do not answer it.
//
// So identical outcomes collapse into one row with a count, and the host whose
// diff differs becomes its own row - which is the host worth looking at, and the
// one a list of 43 reports buries.
//
// One poll per agent, which is what the endpoint hands back: agentId -> taskId.
//
// There is deliberately no confirm button in here. A dry run dispatches nothing
// and writes nothing, so opening the dialog starts it; the thing that *does*
// apply config is the converge button beside the trigger, and that one goes
// through ConfirmDialog. Do not add a primary action here without moving the
// auto-start out of `onOpenChange` first, or the two will race.

// memo because its props are two strings and it sits in the header of a page
// that re-renders on every fleet poll: without it the trigger, the Dialog root
// and the mutation observer were all re-rendered every ten seconds to produce
// the same button.
export const ProfileDryRunDialog = memo(function ProfileDryRunDialog({
  profileId,
  name,
}: {
  profileId: string
  name: string
}) {
  const [open, setOpen] = useState(false)
  const [previews, setPreviews] = useState<Record<string, string>>({})

  const start = useMutation({
    mutationFn: () => api.profiles.test(profileId),
    onSuccess: setPreviews,
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the dry run'),
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // `!start.isPending` as well as "no previews yet": closing and reopening
        // the dialog while the fan-out was still in flight fired a second
        // fleet-wide run against the same profile, because the first had not
        // written its previews yet. Two runs is not just wasted work - the
        // second response replaces the first, so the tasks the dialog is
        // polling are orphaned and the counts read low forever.
        if (next && !start.isPending && Object.keys(previews).length === 0) start.mutate()
      }}
    >
      <DialogTrigger asChild>
        {/* Warm the body's chunk on intent, so by the time the click lands it
            is normally already parsed and the fallback never paints. */}
        <Button variant="outline" size="sm" onPointerEnter={preload} onFocus={preload}>
          <FlaskConical aria-hidden className="size-4" />
          dry run
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          {/* data-verbatim on the name: index.css lowercases `dialog-title` as
              chrome, and the profile's own name is not chrome. Without it a
              profile called `Web-Tier` was announced here as `web-tier`, which
              is the console misreporting the thing the operator is about to act
              on. The words around it stay lowercase, which is why the attribute
              is on a span rather than on the title. */}
          <DialogTitle>
            dry run: <span data-verbatim>{name}</span>
          </DialogTitle>
          <DialogDescription>
            what this profile would change on every agent it matches. nothing is written.
          </DialogDescription>
        </DialogHeader>

        {/* The body is the lazy chunk; the header above is not, so the dialog
            opens with its title on the first frame and only the counts wait.
            The fallback is the body's own "starting" line in the same box, so
            nothing moves when the chunk lands. */}
        <Suspense
          fallback={
            <div aria-busy>
              <div
                role="status"
                className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
              >
                <Loader2 aria-hidden className="size-4 animate-spin" />
                starting…
              </div>
            </div>
          }
        >
          <ProfileDryRunResults previews={previews} start={start} />
        </Suspense>
      </DialogContent>
    </Dialog>
  )
})
