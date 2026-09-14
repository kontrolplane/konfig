import { toast } from 'sonner'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { setTooltipPreference, useTooltipsEnabled, type TooltipPreference } from '@/lib/tooltips'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { BuildVersions } from '@/features/settings/components/BuildVersions'

const TOOLTIPS: TooltipPreference[] = ['on', 'off']

function toTooltips(value: string): TooltipPreference {
  return TOOLTIPS.find((t) => t === value) ?? 'on'
}

export function View() {
  // Read through the store rather than snapshotting it into local state.
  // `lib/tooltips` is an external store with a subscription written for exactly
  // this - every tooltip already consumes it - and a `useState` here would be a
  // second copy of the same value that nothing updates.
  const tooltips: TooltipPreference = useTooltipsEnabled() ? 'on' : 'off'

  // Both preferences live in localStorage, and a browser with storage blocked
  // (Safari private mode, a locked-down profile) applies them for this session
  // and quietly loses them on reload. The theme at least changes under the
  // operator's eyes; the tooltip toggle had no feedback of any kind, so an
  // operator who turned tooltips off and found them back the next morning had
  // nothing to go on. Saying so is the whole fix - there is nowhere else to put
  // the preference.
  function onTooltipsChange(value: string) {
    const next = toTooltips(value)
    if (!setTooltipPreference(next)) {
      toast.warning('tooltip preference applied, but this browser would not save it.')
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="settings" description="manage how the konfig console looks and behaves." />

      <SettingsSection
        // h2, so the outline reads h1 → h2 instead of skipping from the page
        // header straight to the card title's default h3.
        titleAs="h2"
        title="appearance"
        description="this applies immediately and is saved to this browser, not to your account."
      >
        <div className="space-y-4">
          {/* Some tooltips carry detail that is nowhere else on screen - the
              absolute timestamp behind a relative one, the full value behind a
              truncated cell - so the trade is worth stating rather than leaving
              an operator to discover it. Screen readers are unaffected either
              way: those read-outs are rendered as text, not as tooltips. */}
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="tooltips">tooltips</Label>
              {/* Associated with the select rather than left as a loose
                  sibling: on the control itself a screen reader otherwise
                  announced "tooltips, on" and none of what turning it off
                  costs. */}
              <p id="tooltips-help" className="text-ui text-muted-foreground">
                turning these off also hides the exact timestamps and untruncated values some of
                them carry.
              </p>
            </div>
            <Select value={tooltips} onValueChange={onTooltipsChange}>
              <SelectTrigger id="tooltips" aria-describedby="tooltips-help" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TOOLTIPS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </SettingsSection>

      <BuildVersions />
    </div>
  )
}
