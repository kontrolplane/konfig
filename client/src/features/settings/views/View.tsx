import { useState } from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { getTheme, setTheme, type Theme } from '@/lib/theme'
import { PageHeader } from '@/components/PageHeader'
import { SettingsSection } from '@/components/SettingsSection'
import { BuildVersions } from '@/features/settings/components/BuildVersions'

const THEMES: Theme[] = ['light', 'dark', 'system']

// The Select hands back a bare string; match it against the themes we offer so
// the preference stays typed without asserting. 'dark' is the app-wide default.
function toTheme(value: string): Theme {
  return THEMES.find((t) => t === value) ?? 'dark'
}

export function View() {
  const [theme, setThemeState] = useState<Theme>(getTheme())

  function onThemeChange(value: string) {
    const next = toTheme(value)
    setThemeState(next)
    setTheme(next)
  }

  return (
    <div className="space-y-6">
      <PageHeader title="settings" description="manage how the konfig console looks and behaves." />

      <SettingsSection
        title="appearance"
        description="theme applies immediately and is saved to this browser."
      >
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="theme">theme</Label>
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
      </SettingsSection>

      <BuildVersions />
    </div>
  )
}
