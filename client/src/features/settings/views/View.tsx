import { toast } from 'sonner'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { setTheme, useTheme, type Theme } from '@/lib/theme'
import { setTooltipPreference, useTooltipsEnabled, type TooltipPreference } from '@/lib/tooltips'
import { subtextClass } from '@/components/typography'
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

// The two preferences, and what is running.
//
// This page has no §1 read of its own and that is a fact about it rather than an
// omission: both preferences are synchronous reads of localStorage through an
// external store, so there is no pending, no error and no empty to distinguish -
// the value is either there or it is the default, and a browser that will not
// keep it is reported on write, below. The one thing this page does read from the
// controlplane is its build, and all six of that read's readings live in
// BuildVersions.
export function View() {
  // Subscribed through the stores rather than copied into useState. The copy was
  // the bug waiting to happen: the value was read once at mount, so anything
  // that changed the preference from somewhere else - a second settings tab, a
  // future toggle in the user menu, or the OS flipping under a `system`
  // preference - left this Select naming a theme the console was not painting.
  // The stores exist precisely so a reader does not have to own the state, and
  // the Toaster already reads them this way.
  const theme = useTheme()
  const tooltips: TooltipPreference = useTooltipsEnabled() ? 'on' : 'off'

  // Both preferences live in localStorage, and a browser with storage blocked
  // (Safari private mode, a locked-down profile) applies them for this session
  // and quietly loses them on reload. The theme at least changes under the
  // operator's eyes; the tooltip toggle had no feedback of any kind, so an
  // operator who turned tooltips off and found them back the next morning had
  // nothing to go on. Saying so is the whole fix - there is nowhere else to put
  // the preference.
  function onThemeChange(value: string) {
    if (!setTheme(toTheme(value))) {
      toast.warning('theme applied, but this browser would not save it for next time.')
    }
  }

  function onTooltipsChange(value: string) {
    if (!setTooltipPreference(toTooltips(value))) {
      toast.warning('tooltip preference applied, but this browser would not save it.')
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="settings" description="manage how the konfig console looks and behaves." />

      <SettingsSection
        title="appearance"
        description="these apply immediately and are saved to this browser, not to your account."
        // h2, not the default h3: PageHeader owns the page's only h1, and a
        // section heading two levels below it leaves a hole in the outline that
        // a screen reader reads as a missing section.
        titleAs="h2"
      >
        <div className="space-y-4">
          {/* flex-col on a phone: "theme" beside a 10rem select fits, but the
              tooltips row's sentence beside one does not, and a row that cannot
              shrink scrolls the page sideways. Both rows wrap the same way so
              the two selects stay aligned on every width. */}
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center sm:gap-4">
            <Label htmlFor="theme">theme</Label>
            {/* The trigger names the theme in force, so its accessible name is
                "theme" followed by the current value - the state is announced
                rather than implied by which option looks pressed.

                SelectValue is given children rather than left to resolve the
                selected item's own text: that lookup only happens once the
                items have registered themselves, so on first paint the trigger
                rendered empty and the control read as a preference nobody had
                set. Our options are the values, so there is nothing to look
                up. */}
            <Select value={theme} onValueChange={onThemeChange}>
              <SelectTrigger id="theme" className="w-40 shrink-0">
                <SelectValue>{theme}</SelectValue>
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
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start sm:gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="tooltips">tooltips</Label>
              {/* aria-describedby rather than a paragraph that merely sits
                  nearby: the trade-off is the reason someone would change this
                  setting, and a reader who arrives on the control by keyboard
                  never passes the text. */}
              <p id="tooltips-trade" className={subtextClass}>
                turning these off also hides the exact timestamps and untruncated values some of
                them carry.
              </p>
            </div>
            <Select value={tooltips} onValueChange={onTooltipsChange}>
              <SelectTrigger
                id="tooltips"
                aria-describedby="tooltips-trade"
                className="w-40 shrink-0"
              >
                <SelectValue>{tooltips}</SelectValue>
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
