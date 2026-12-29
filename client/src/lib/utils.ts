import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'
import { toast } from 'sonner'

// tailwind-merge has to be told about `text-ui`, and until it was it silently
// deleted it.
//
// tailwind-merge decides which group a `text-*` class belongs to by looking at
// the value: a t-shirt size is a font-size, anything else is a colour. `2xs`
// and `xs` pass that test, so `--text-2xs` and `--text-xs` were always fine.
// `ui` does not, so `text-ui` was filed as a *colour* - which put it in the
// same conflict group as `text-muted-foreground`, and the later class won:
//
//   twMerge('text-ui text-muted-foreground') === 'text-muted-foreground'
//
// So every `cn(...)` that paired the size with a colour dropped the size and
// rendered at whatever the parent happened to be. That is the same class of bug
// index.css's `--text-*` steps were introduced to fix (45 of 65 call sites
// inheriting the wrong leading), reintroduced one layer further down and
// invisible in the source, because the className reads correctly.
//
// It is not hypothetical: `typography.ts`'s `subtextClass` is exactly
// `text-ui text-muted-foreground`, and it is composed through `cn` at 62 call
// sites, plus four more that write the pair out by hand. All of them were
// rendering at the inherited size.
//
// Registered as a font-size rather than renamed, because the token's name is
// the thing the interface is written in terms of. Only `ui` needs this: every
// other custom token in index.css is either a real t-shirt size (`rounded-4xl`),
// a scale number (`max-h-112`), or genuinely a colour (`text-success`,
// `bg-code`), and all of those group correctly on their own.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['ui'] }] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Compact relative time ("3h ago"); pair with the full timestamp (see
// DateTooltip) for timezone clarity.
//
// A timestamp the console cannot read reads "unknown" rather than rendering
// arithmetic. `new Date('').getTime()` is NaN and every comparison against NaN
// is false, so the chain below used to fall all the way through and print
// "NaNy ago" - which reads as a broken console rather than as a field that
// never arrived. The wire produces exactly that: `last_run_at`,
// `last_synced_at`, `orphaned_at` and `converged_at` are all optional or
// nullable in api/types.ts, so a schedule that has never run is the ordinary
// case, not the pathological one. A null or the Go zero time
// ("0001-01-01T00:00:00Z") parses to something valid but not real - the epoch,
// or the year 1 - and printed "56y ago" / "2025y ago"; nothing in a fleet
// predates 1970, so a non-positive instant is "unknown" too. "unknown" is the
// word the rest of the console already uses for a value it was not told
// (BuildVersions, the agent detail header, the dashboard).
//
// Floors rather than rounds, and that is not cosmetic either. Rounding at every
// step overstated age at each unit boundary: 23h40m read "1d ago", 29½ days
// read "1mo ago", and 345 days read "1y ago" - a whole unit older than the
// thing is, on pages that poll every five seconds. Flooring is what "ago"
// means: elapsed whole units.
//
// A future timestamp stays "just now" rather than going negative. Clock skew
// between an agent and the controlplane is ordinary, and "last seen -1m ago"
// reads as a bug in the console rather than as a clock. A deliberately future
// date (an invitation's expiry) cannot be phrased by this function at all;
// access/invite/View.tsx renders the absolute date instead, on purpose.
export function relativeTime(iso: string | null | undefined): string {
  const at = iso ? new Date(iso).getTime() : NaN
  if (!Number.isFinite(at) || at <= 0) return 'unknown'

  const diff = Date.now() - at
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const d = Math.floor(hr / 24)
  if (d < 30) return `${d}d ago`
  const mo = Math.floor(d / 30)
  if (mo < 12) return `${mo}mo ago`
  return `${Math.floor(mo / 12)}y ago`
}

// relativeTime's counterpart for an instant that is meant to be ahead: a
// schedule's next run. Kept apart rather than teaching relativeTime about the
// future, because there a future instant is clock skew and "just now" is the
// deliberate reading - a host a minute ahead must not say "last seen in 1m".
//
// An instant already passed reads "due now": the sweep fires within its 30s
// tick, so the window between the next run coming due and the page refetching
// a new one is the only time this is seen, and "in 0m" would be a number that
// means nothing.
export function relativeUntil(iso: string | null | undefined): string {
  const at = iso ? new Date(iso).getTime() : NaN
  if (!Number.isFinite(at) || at <= 0) return 'unknown'

  const min = Math.ceil((at - Date.now()) / 60000)
  if (min < 1) return 'due now'
  if (min < 60) return `in ${min}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `in ${hr}h`
  const d = Math.floor(hr / 24)
  if (d < 30) return `in ${d}d`
  const mo = Math.floor(d / 30)
  if (mo < 12) return `in ${mo}mo`
  return `in ${Math.floor(mo / 12)}y`
}

// Copy text to the clipboard and toast the outcome. Shared by the cluster
// detail copy actions (id, name, link, kubeconfig).
export async function copyToClipboard(text: string, message = 'copied') {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(message)
  } catch {
    toast.error('could not copy to clipboard')
  }
}
