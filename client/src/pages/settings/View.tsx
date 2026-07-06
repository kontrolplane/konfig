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
import { SettingsSection } from '@/components/SettingsSection'

export function View() {
  const [theme, setThemeState] = useState<Theme>(getTheme())

  function onThemeChange(value: string) {
    const next = value as Theme
    setThemeState(next)
    setTheme(next)
  }

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">
        manage how the konfig console looks and behaves.
      </p>

      <SettingsSection
        title="appearance"
        description="theme applies immediately and is saved to this browser."
      >
        <div className="flex items-center justify-between gap-4">
          <Label>theme</Label>
          <Select value={theme} onValueChange={onThemeChange}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="light">light</SelectItem>
              <SelectItem value="dark">dark</SelectItem>
              <SelectItem value="system">system</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </SettingsSection>
    </div>
  )
}
