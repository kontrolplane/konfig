import { toast } from 'sonner'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { setTheme, useResolvedTheme, useTheme, type Theme } from '@/lib/theme'
import { setTooltipPreference, useTooltipsEnabled, type TooltipPreference } from '@/lib/tooltips'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { BuildVersions } from '@/features/settings/components/BuildVersions'

const THEMES: Theme[] = ['light', 'dark', 'system']
const TOOLTIPS: TooltipPreference[] = ['on', 'off']

// The Select hands back a bare string; match it against the themes we offer so
// the preference stays typed without asserting. 'dark' is the app-wide default.
function toTheme(value: string): Theme {
  return THEMES.find((t) => t === value) ?? 'dark'
}

function toTooltips(value: string): TooltipPreference {
  return TOOLTIPS.find((t) => t === value) ?? 'on'
}

export function View() {
  // Read through the two stores rather than snapshotting them into local state.
  // Both `lib/theme` and `lib/tooltips` are external stores with subscriptions
  // written for exactly this - the Toaster and every tooltip already consume
  // them - and a `useState(getTheme())` here was a second copy of the same
  // value that nothing updates. Any other writer of setTheme (a keyboard
  // shortcut, a menu item in the nav) would have left these selects showing the
  // preference the operator no longer has.
  const theme = useTheme()
  const tooltips: TooltipPreference = useTooltipsEnabled() ? 'on' : 'off'
  // What `system` is currently painting. Picking it on a device that already
  // matches the old theme changes nothing on screen, so without this line an
  // operator cannot tell whether the preference took.
  const resolved = useResolvedTheme()

  // Both preferences live in localStorage, and a browser with storage blocked
  // (Safari private mode, a locked-down profile) applies them for this session
  // and quietly loses them on reload. The theme at least changes under the
  // operator's eyes; the tooltip toggle had no feedback of any kind, so an
  // operator who turned tooltips off and found them back the next morning had
  // nothing to go on. Saying so is the whole fix - there is nowhere else to put
  // the preference.
  function onThemeChange(value: string) {
    const next = toTheme(value)
    if (!setTheme(next)) {
      toast.warning('theme applied, but this browser would not save it for next time.')
    }
  }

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
        description="these apply immediately and are saved to this browser, not to your account."
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="theme">theme</Label>
              {theme === 'system' && (
                <p className="text-ui text-muted-foreground">following this device: {resolved}</p>
              )}
            </div>
            <Select value={theme} onValueChange={onThemeChange}>
              <SelectTrigger id="theme" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {THEMES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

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
